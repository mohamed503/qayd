B="/c/Program Files/PostgreSQL/16/bin"; P="-p 55444 -h 127.0.0.1 -U postgres"; Q="$B/psql.exe"
"$Q" $P -q <<'X'
drop table if exists jl; 
do $$ begin if not exists(select 1 from pg_roles where rolname='qayd_app') then create role qayd_app login; end if; end $$;
create schema if not exists app; create or replace function app.company_id() returns uuid language sql stable as $$ select nullif(current_setting('app.company_id',true),'')::uuid $$;
grant usage on schema app,public to qayd_app;
create table jp(company_id uuid not null, entry_id uuid not null, line smallint, account_id uuid, entry_date date not null, amount numeric(18,3), primary key(company_id,entry_id,line));
create table jh(like jp) partition by hash(company_id);
do $$ begin for i in 0..31 loop execute format('create table jh_%s partition of jh for values with (modulus 32, remainder %s)',i,i); end loop; end $$;
alter table jh add primary key(company_id,entry_id,line);
insert into jp select company_id,entry_id,line,account_id,entry_date,amount from src limit 1000000; insert into jh select * from jp;
create index on jp(company_id,account_id,entry_date,entry_id,line); create index on jh(company_id,account_id,entry_date,entry_id,line);
alter table jp enable row level security; alter table jp force row level security; create policy p on jp using(company_id=(select app.company_id()));
alter table jh enable row level security; alter table jh force row level security; create policy p on jh using(company_id=(select app.company_id()));
grant select on jp,jh to qayd_app; vacuum analyze jp; vacuum analyze jh;
X
for t in jp jh; do for c in 1 8; do
cat > q.sql <<X
begin;
set local app.company_id='$("$Q" $P -Atc "select md5('c77')::uuid")';
select * from $t where account_id=md5('a5')::uuid order by entry_date,entry_id,line limit 50;
commit;
X
 "$B/pgbench.exe" $P -U qayd_app -n -c $c -j 4 -T 6 -f q.sql postgres 2>&1 | awk -v l="$t RLS c=$c" '/latency average/{a=$4}/^tps/{printf "%-16s avg_ms=%s tps=%.0f\n",l,a,$3}'
 "$B/pgbench.exe" $P -U qayd_app -n -M prepared -c $c -j 4 -T 6 -f q.sql postgres 2>&1 | awk -v l="$t RLS prep c=$c" '/latency average/{a=$4}/^tps/{printf "%-16s avg_ms=%s tps=%.0f\n",l,a,$3}'
 done; done
echo "select * from jh where company_id=md5('c77')::uuid and account_id=md5('a5')::uuid order by entry_date,entry_id,line limit 50;" > q.sql
"$B/pgbench.exe" $P -n -c 8 -j 4 -T 6 -f q.sql postgres 2>&1 | awk '/latency average/{a=$4}/^tps/{printf "jh literal c=8 avg_ms=%s tps=%.0f\n",a,$3}'
echo "== uuid4 vs uuid7 insert 1M (PK company,id)"
"$Q" $P -q <<'X'
\timing on
create table k7(company_id uuid,id uuid,x int,primary key(company_id,id)); create table k4(like k7 including all); create table kb(id bigint generated always as identity primary key, company_id uuid, x int);
insert into k7 select company_id,entry_id,1 from src limit 1000000 on conflict do nothing;
insert into k4 select company_id,gen_random_uuid(),1 from src limit 1000000;
X
"$Q" $P -Atc "select 'k7 idx MB',pg_relation_size('k7_pkey')/1000000,'k4 idx MB',pg_relation_size('k4_pkey')/1000000"
echo "== operations partitioned by uuid7 range"
"$Q" $P -q <<'X'
create function lo(ts timestamptz) returns uuid language sql immutable as $$ select (substr(lpad(to_hex((extract(epoch from ts)*1000)::bigint),12,'0'),1,12)||repeat('0',20))::uuid $$;
create table ops(company_id uuid, operation_id uuid, r int, primary key(company_id,operation_id)) partition by range(operation_id);
do $$ begin for i in 0..14 loop execute format('create table ops_%s partition of ops for values from (%L) to (%L)',i,lo(timestamptz '2026-01-01 00:00+00'+make_interval(months=>i)),lo(timestamptz '2026-01-01 00:00+00'+make_interval(months=>i+1))); end loop; end $$;
X
"$Q" $P -At <<'X'
create temp table z as select u7(timestamptz '2026-03-15') id;
insert into ops select md5('c1')::uuid,id,1 from z on conflict do nothing;
insert into ops select md5('c1')::uuid,id,2 from z on conflict do nothing;
select 'rows', count(*), min(r) from ops;
insert into ops select md5('c1')::uuid, u7(timestamptz '2026-01-01'+make_interval(secs=>g*30)),1 from generate_series(1,800000) g;
analyze ops;
prepare f(uuid) as select * from ops where company_id=md5('c1')::uuid and operation_id=$1;
explain (analyze,costs off) execute f('019b76da-a800-7000-8000-000000000001');
insert into ops values(md5('c1')::uuid,'00000000-0000-7000-8000-000000000001',1);
X
echo DONE
