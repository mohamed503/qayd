B="/c/Program Files/PostgreSQL/16/bin"; P="-p 55444 -h 127.0.0.1 -U postgres"; Q="$B/psql.exe"
"$Q" $P -Atc "select 1" >/dev/null 2>&1 || "$B/pg_ctl.exe" -D D:/qayd-r205/data -l D:/qayd-r205/log.txt -w start >/dev/null 2>&1 </dev/null
"$Q" $P -qc "alter system set synchronous_commit=off" -c "alter system set maintenance_work_mem='512MB'" -c "select pg_reload_conf()" >/dev/null
"$Q" $P -q <<'X'
create extension if not exists pgcrypto;
create or replace function u7(ts timestamptz) returns uuid language sql volatile as $$ select encode(set_bit(set_bit(overlay(uuid_send(gen_random_uuid()) placing substring(int8send((extract(epoch from ts)*1000)::bigint) from 3) from 1 for 6),52,1),53,1),'hex')::uuid $$;
create unlogged table src as select case when g%5=0 then md5('c1')::uuid else md5('c'||(2+(random()*1998)::int))::uuid end company_id, u7(timestamptz '2025-01-01'+make_interval(secs=>g*10.5)) entry_id, (g%4)::smallint line, md5('a'||(g%60))::uuid account_id, (timestamptz '2025-01-01'+make_interval(secs=>g*10.5))::date entry_date, (g%1000+1)::numeric(18,3) amount, md5('b'||(g%5))::uuid branch_id, case when g%10=0 then md5('p'||(random()*5000)::int)::uuid end party_id from generate_series(1,6000000) g;
analyze src;
X
for v in plain hash32 month24 v4; do
 "$Q" $P -qc "drop table if exists jl"
 case $v in
 plain|v4) "$Q" $P -qc "create table jl(company_id uuid not null, entry_id uuid not null, line smallint, account_id uuid, entry_date date not null, amount numeric(18,3), branch_id uuid, party_id uuid)";;
 hash32) "$Q" $P -qc "create table jl(company_id uuid not null, entry_id uuid not null, line smallint, account_id uuid, entry_date date not null, amount numeric(18,3), branch_id uuid, party_id uuid) partition by hash(company_id)"; for i in $(seq 0 31); do "$Q" $P -qc "create table jl_$i partition of jl for values with (modulus 32, remainder $i)"; done;;
 month24) "$Q" $P -qc "create table jl(company_id uuid not null, entry_id uuid not null, line smallint, account_id uuid, entry_date date not null, amount numeric(18,3), branch_id uuid, party_id uuid) partition by range(entry_date)"; "$Q" $P -qc "do \$\$ begin for i in 0..23 loop execute format('create table jl_%s partition of jl for values from (%L) to (%L)',i,date '2025-01-01'+make_interval(months=>i),date '2025-01-01'+make_interval(months=>i+1)); end loop; end \$\$" -c "create table jl_d partition of jl default";;
 esac
 PKC="company_id,entry_id,line"; [ $v = month24 ] && PKC="company_id,entry_id,line,entry_date"
 "$Q" $P -qc "alter table jl add primary key($PKC)" -c "create index on jl(company_id,account_id,entry_date,entry_id,line)" -c "create index on jl(company_id,party_id,entry_date,entry_id) where party_id is not null"
 E=entry_id; [ $v = v4 ] && E="gen_random_uuid()"
 s=$(date +%s%N); "$Q" $P -qc "insert into jl select company_id,$E,line,account_id,entry_date,amount,branch_id,party_id from src limit 3000000"; e=$(date +%s%N)
 sz=$("$Q" $P -Atc "select round(sum(pg_total_relation_size(relid))/1e6) from pg_partition_tree('jl')")
 [ -z "$sz" ] && sz=$("$Q" $P -Atc "select round(pg_total_relation_size('jl')/1e6)")
 "$Q" $P -qc "vacuum analyze jl"
 echo "## $v insert3M_s=$(( (e-s)/1000000000 )) size_MB=$sz"
 q(){ echo "$2" > q.sql; "$B/pgbench.exe" $P -n -c 1 -T 4 -f q.sql postgres 2>&1 | awk -v l="$1" '/latency average/{printf "  %-28s %s ms\n",l,$4}'; }
 [ $v = v4 ] && continue
 ID=$("$Q" $P -Atc "select entry_id from jl where company_id=md5('c1')::uuid offset 1000 limit 1")
 q "by entry" "select * from jl where company_id=md5('c1')::uuid and entry_id='$ID';"
 q "ledger page big co" "select * from jl where company_id=md5('c1')::uuid and account_id=md5('a5')::uuid order by entry_date,entry_id,line limit 100;"
 q "ledger page small co" "select * from jl where company_id=md5('c77')::uuid and account_id=md5('a5')::uuid order by entry_date,entry_id,line limit 100;"
 q "TB 1 month big" "select account_id,sum(amount) from jl where company_id=md5('c1')::uuid and entry_date>='2025-06-01' and entry_date<'2025-07-01' group by 1;"
 q "TB 1 month small" "select account_id,sum(amount) from jl where company_id=md5('c77')::uuid and entry_date>='2025-06-01' and entry_date<'2025-07-01' group by 1;"
 q "TB all big" "select account_id,sum(amount) from jl where company_id=md5('c1')::uuid group by 1;"
 q "party stmt" "select * from jl where company_id=md5('c1')::uuid and party_id=md5('p7')::uuid order by entry_date desc,entry_id desc limit 100;"
 "$Q" $P -Atc "explain (analyze,costs off) select * from jl where company_id=md5('c1')::uuid and entry_id='$ID'" | grep -E "Planning Time"
done
echo DONE
