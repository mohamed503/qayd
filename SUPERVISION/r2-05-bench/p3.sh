B="/c/Program Files/PostgreSQL/16/bin"; P="-p 55444 -h 127.0.0.1 -U postgres"; Q="$B/psql.exe"
"$Q" $P -q -At <<'X'
set timezone='UTC';
insert into ops select md5('c1')::uuid, u7(timestamptz '2026-01-02 00:00+00'+make_interval(secs=>g*30)),1 from generate_series(1,800000) g;
analyze ops; select 'ops rows',count(*) from ops;
create table opn(company_id uuid, operation_id uuid, r int, primary key(company_id,operation_id)); insert into opn select * from ops; analyze opn;
create function ins(t text) returns void language plpgsql as $$ begin if t='p' then insert into ops values(md5('c1')::uuid,u7(timestamptz '2026-09-01 00:00+00'+random()*interval '10 days'),1) on conflict do nothing; else insert into opn values(md5('c1')::uuid,u7(timestamptz '2026-09-01 00:00+00'+random()*interval '10 days'),1) on conflict do nothing; end if; end $$;
X
for t in p n; do echo "select ins('$t');" > q.sql; "$B/pgbench.exe" $P -n -c 4 -j 2 -T 5 -f q.sql postgres 2>&1 | awk -v l="ops $t" '/latency average/{print l,"avg_ms="$4}'; done
"$Q" $P -At <<'X'
\timing on
delete from opn where operation_id < lo(timestamptz '2026-02-01 00:00+00');
drop table ops_0;
X
P="-p 55445 -h 127.0.0.1 -U postgres"; sleep 2
d0=$("$Q" $P -Atc "select deadlocks from pg_stat_database where datname='postgres'")
for k in 1 2 3 4 5 6; do u=$((300+k)); echo "select book_unit2($u,'2027-03-01 12:00+00',24);" > a.sql; "$B/pgbench.exe" $P -n -c 50 -j 6 -t 1 -f a.sql postgres 2>/dev/null | grep "failed"; "$Q" $P -Atc "select count(*) from occ where unit=$u"; done | sort | uniq -c
sleep 2; echo "deadlocks delta $(( $("$Q" $P -Atc "select deadlocks from pg_stat_database where datname='postgres'") - d0 ))"
