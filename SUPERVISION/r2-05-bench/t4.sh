B="/c/Program Files/PostgreSQL/16/bin"; P="-p 55445 -h 127.0.0.1 -U postgres"; Q="$B/psql.exe"
d0=$("$Q" $P -Atc "select deadlocks from pg_stat_database where datname='postgres'")
for v in book_unit book_unit2; do t0=$(date +%s%N); bad=0; mult=0
 for k in 1 2 3 4 5 6; do u=$((100+k)); [ $v = book_unit2 ] && u=$((200+k))
  echo "select $v($u,'2027-03-01 12:00+00',24);" > a.sql
  f=$(timeout 40 "$B/pgbench.exe" $P -n -c 50 -j 6 -t 1 -f a.sql postgres 2>/dev/null | awk '/number of failed/{print $5}'); bad=$((bad+${f:-50}))
  n=$("$Q" $P -Atc "select count(*) from occ where unit=$u"); [ "$n" = 1 ] || mult=$((mult+1)); done
 d1=$("$Q" $P -Atc "select deadlocks from pg_stat_database where datname='postgres'")
 echo "$v rounds=6 failed_clients=$bad wrong_rounds=$mult deadlocks=$((d1-d0)) ms=$(( ($(date +%s%N)-t0)/1000000 ))"; d0=$d1; done
"$Q" $P -d postgres -U qayd_app -Atc "select 'no context rows', count(*) from r1"
U=$("$Q" $P -Atc "select md5('co7')::uuid")
"$Q" $P -U qayd_app -d postgres -At <<X
begin; set local app.company_id='$U'; explain (analyze,costs off,buffers,timing off) select * from r1 order by d,id limit 100; commit;
select 'after commit ctx='||coalesce(nullif(current_setting('app.company_id',true),''),'none');
insert into r1(company_id) values(uuid7());
X
