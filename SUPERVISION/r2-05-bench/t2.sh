B="/c/Program Files/PostgreSQL/16/bin"; P="-p 55445 -h 127.0.0.1 -U postgres"; Q="$B/psql.exe"
"$Q" $P -qc "alter system set wal_sync_method='open_datasync'" -c "select pg_reload_conf()" >/dev/null
pg(){ "$B/pgbench.exe" $P -n -c $2 -j 6 $3 -f $1 -r postgres 2>&1 | awk -v l="$4" '/latency average/{a=$4}/^tps/{t=$3}/number of failed/{f=$5}END{printf "%-30s tps=%.0f avg_ms=%s failed=%s\n",l,t,a,f}'; }
echo "== envelope overhead (1 client)"
echo "select sale(3,false,false,0,10,null,false);" > a.sql; pg a.sql 1 "-T 6" stock_only
echo "select sale(3,false,false,0,10,null,true);" > a.sql; pg a.sql 1 "-T 6" +journal
echo "select sale(3,true,false,0,10,null,true);" > a.sql; pg a.sql 1 "-T 6" +envelope
echo "select 1;" > a.sql; pg a.sql 1 "-T 3" select1
echo "insert into audit_events values(md5('c1')::uuid,uuid7(),uuid7(),uuid7(),'x');" > a.sql; pg a.sql 1 "-T 5" one_row_commit
echo "== audit starvation: exclusive waiter while 16 sellers"
for m in 2 3; do
 echo "select sale($m,true,false,:client_id,10);" > a.sql
 "$B/pgbench.exe" $P -n -c 16 -j 4 -T 14 -f a.sql postgres >/dev/null 2>&1 &
 sleep 3
 for k in 1 2 3; do
  if [ $m = 2 ]; then X="begin; set local lock_timeout='6s'; select 1 from warehouses for update; commit;"; else X="begin; set local lock_timeout='6s'; select pg_advisory_xact_lock(77); commit;"; fi
  s=$(date +%s%N); "$Q" $P -qAtc "$X" >/dev/null 2>e.txt; r=$?; e=$(date +%s%N); echo "mode=$m try=$k wait_ms=$(( (e-s)/1000000 )) $(head -c 80 e.txt)"
 done; wait
done
echo "== last piece: 50 concurrent"
"$Q" $P -qc "create table if not exists lastp(id int primary key, on_hand int check(on_hand>=0)); insert into lastp values(1,1) on conflict(id) do update set on_hand=1; create or replace function take() returns text language plpgsql as \$\$ declare x int; begin select on_hand into x from lastp where id=1 for update; if x<1 then return 'no'; end if; update lastp set on_hand=on_hand-1; perform pg_sleep(0.01); insert into audit_events values(md5('c1')::uuid,uuid7(),uuid7(),uuid7(),'TOOK'); return 'ok'; end \$\$"
echo "select take();" > a.sql; pg a.sql 50 "-t 1" lastpiece; "$Q" $P -Atc "select 'winners',count(*) from audit_events where action='TOOK'" -c "select 'left',on_hand from lastp"
echo "== same operation_id x50"
echo "select sale(3,true,false,0,10,'01a2313d-0000-7000-8000-000000000001');" > a.sql; pg a.sql 50 "-t 2" idem; "$Q" $P -Atc "select 'invoices for op',count(*) from invoices where operation_id='01a2313d-0000-7000-8000-000000000001'" -c "select 'ops',count(*) from operations where operation_id='01a2313d-0000-7000-8000-000000000001'"
echo "== rental"
echo "select book_unit(1,'2027-01-01 12:00+00',24);" > a.sql; pg a.sql 50 "-t 1" unit50; "$Q" $P -Atc "select 'unit bookings',count(*) from occ where unit=1" -c "select 'back-to-back', book_unit(1,'2027-01-02 12:00+00',24)"
echo "select book_pool(1,'2027-02-01'::timestamptz+make_interval(hours=>(random()*720)::int),48,(1+random()*60)::int);" > a.sql; pg a.sql 50 "-t 40" pool2000
"$Q" $P -Atc "select 'max peak (cap 500)', max(pool_peak(1,tstzrange(p0,p0+'1 min'))) from generate_series('2027-02-01'::timestamptz,'2027-03-05','30 min') p0" -c "select 'booked',count(*) from occ where pool=1"
"$Q" $P -qc "insert into occ(pool,qty,p) select 2+g%200,1,tstzrange(now()+make_interval(hours=>(random()*8000)::int), now()+make_interval(hours=>8000+(random()*100)::int)) from generate_series(1,1) g; insert into occ(pool,qty,p) select 2+(g%200),1,tstzrange(t,t+'48h') from (select g, now()+make_interval(hours=>(random()*8760)::int) t from generate_series(1,200000) g) z; analyze occ"
"$Q" $P -Atc "explain (analyze,costs off,summary on) select pool_peak(5,tstzrange(now()+'100 days',now()+'103 days'))" | tail -2
"$Q" $P -c "insert into occ(unit,p) select 1000+g%2000, tstzrange(t,t+'20h') from (select g, '2028-01-01'::timestamptz+make_interval(days=>(g/2000)) t from generate_series(0,199999) g) z" 
echo "select book_unit(1000+(random()*1999)::int,'2028-06-01'::timestamptz+make_interval(hours=>(random()*200)::int),3);" > a.sql; pg a.sql 8 "-T 5" unit_in_200k
