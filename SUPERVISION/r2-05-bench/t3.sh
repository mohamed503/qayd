B="/c/Program Files/PostgreSQL/16/bin"; P="-p 55445 -h 127.0.0.1 -U postgres"; Q="$B/psql.exe"
pg(){ "$B/pgbench.exe" $P -n -c $2 -j 6 $3 -f $1 --failures-detailed postgres 2>err.txt | awk -v l="$4" '/latency average/{a=$4}/^tps/{t=$3}/number of failed/{f=$5}/deadlock failures/{d=$5}END{printf "%-30s tps=%.0f avg_ms=%s failed=%s dl=%s\n",l,t,a,f,d}'; grep -hoE "ERROR: +.*" err.txt | sort | uniq -c | head -2; }
echo "select book_unit(2,'2027-01-01 12:00+00',24);" > a.sql; pg a.sql 50 "-t 1" "EXCLUDE only"
"$Q" $P -qc "create table runit(id int primary key); insert into runit select generate_series(1,3000); create function book_unit2(u int, s timestamptz, h int) returns text language plpgsql as \$\$ begin perform 1 from runit where id=u for update; if exists(select 1 from occ where unit=u and live and p && tstzrange(s,s+make_interval(hours=>h),'[)')) then return 'taken'; end if; insert into occ(unit,p) values(u,tstzrange(s,s+make_interval(hours=>h),'[)')); return 'ok'; end \$\$"
echo "select book_unit2(3,'2027-01-01 12:00+00',24);" > a.sql; pg a.sql 50 "-t 1" "row lock + EXCLUDE"; "$Q" $P -Atc "select 'booked', count(*) from occ where unit=3"
echo "== CPU cost, synchronous_commit=off, 1 client"
export PGOPTIONS="-c synchronous_commit=off"
for x in "stock_only|sale(3,false,false,0,10,null,false)" "+journal|sale(3,false,false,0,10,null,true)" "+envelope|sale(3,true,false,0,10,null,true)" "1line_full|sale(3,true,false,0,1,null,true)"; do echo "select ${x#*|};" > a.sql; pg a.sql 1 "-T 5" "${x%%|*}"; done
echo "select sale(3,true,false,:client_id,10,null,true);" > a.sql; pg a.sql 8 "-T 5" "full 8 clients async"
unset PGOPTIONS
echo "== commit cost only"; echo "insert into audit_events values(md5('c1')::uuid,uuid7(),uuid7(),uuid7(),'x');" > a.sql; PGOPTIONS="-c synchronous_commit=off" pg a.sql 1 "-T 3" "one row async"
echo "== RLS"
"$Q" $P -q <<'X'
create role qayd_app login; grant usage on schema public, app to qayd_app; grant select on all tables in schema public to qayd_app; grant execute on function app.company_id() to qayd_app;
create table r1(company_id uuid, id uuid default uuid7(), branch uuid, d date, amt numeric, primary key(company_id,id));
insert into r1(company_id,branch,d,amt) select md5('co'||(g%2000))::uuid, md5('b'||g%5)::uuid, date '2026-01-01'+(g%365), g from generate_series(1,1000000) g; 
create index on r1(company_id,d,id); analyze r1; grant select on r1 to qayd_app;
alter table r1 enable row level security; alter table r1 force row level security;
create policy p on r1 using (company_id = (select app.company_id()));
X
echo "begin; set local app.company_id='$("$Q" $P -Atc "select md5('co7')::uuid")'; select * from r1 order by d,id limit 100; commit;" > a.sql
"$B/pgbench.exe" $P -n -c 1 -T 4 -f a.sql -U qayd_app postgres 2>&1 | awk '/latency average/{print "RLS page+SET LOCAL avg_ms="$4}'
echo "select * from r1 where company_id=md5('co7')::uuid order by d,id limit 100;" > a.sql; "$B/pgbench.exe" $P -n -c 1 -T 4 -f a.sql postgres 2>&1 | awk '/latency average/{print "no RLS page avg_ms="$4}'
"$Q" $P -U qayd_app -Atc "select 'no context rows', count(*) from r1"
"$Q" $P -U qayd_app -At <<'X'
begin; set local app.company_id='ac627ab1-ccbd-b62e-c96e-702f07f6425b'; explain (analyze,costs off,buffers) select * from r1 order by d,id limit 100; commit;
select 'leak after commit', coalesce(nullif(current_setting('app.company_id',true),''),'none');
X
echo "== account determination (rules)"
"$Q" $P -q <<'X'
create table acc_det(company_id uuid, role int, pg int, ig int, act int, br int, acc uuid); insert into acc_det select md5('co'||c)::uuid, r, nullif(k%4,0), nullif(k%5,0), null, null, uuid7() from generate_series(1,2000) c, generate_series(1,30) r, generate_series(0,5) k; create index on acc_det(company_id,role); analyze acc_det;
create function det(c uuid, r int, p int,i int) returns uuid language sql stable as $$ select acc from acc_det where company_id=c and role=r and (pg is null or pg=p) and (ig is null or ig=i) order by (pg is not null)::int*8+(ig is not null)::int*4 desc limit 1 $$;
X
echo "select det(md5('co9')::uuid,r,1,2) from generate_series(1,10) r;" > a.sql; "$B/pgbench.exe" $P -n -c 1 -T 4 -f a.sql postgres 2>&1 | awk '/latency average/{print "10 roles avg_ms="$4}'
"$Q" $P -Atc "select relname, round(1.0*pg_total_relation_size(relid)/n_live_tup) bytes_per_row, n_live_tup from pg_stat_user_tables where relname in ('operations','audit_events','outbox','journal_lines','stock_movements','invoice_lines','journal_entries','invoices') order by 1"
