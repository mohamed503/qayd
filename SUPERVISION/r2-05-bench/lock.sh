B="/c/Program Files/PostgreSQL/16/bin"; P="-p 55445 -h 127.0.0.1 -U postgres"
run(){ # label lock env hot brmode clients
 echo "select sale($2,$3,$4,$5,10);" > s_$1.sql
 "$B/pgbench.exe" $P -n -c $6 -j 6 -T 8 -f s_$1.sql --failures-detailed postgres 2>&1 | awk -v l="$1 c=$6" '/latency average/{a=$4}/^tps/{t=$3}/number of failed/{f=$5}END{printf "%-26s tps=%.0f avg_ms=%s failed=%s\n",l,t,a,f}'
}
for sm in open_datasync fsync; do
 "$B/psql.exe" $P -qc "alter system set wal_sync_method='$sm'" -c "select pg_reload_conf()" >/dev/null; sleep 1
 echo "== $sm"
 run L2_FOR_UPDATE 1 true false :client_id 16
 run L2_FOR_SHARE 2 true false :client_id 16
 run L2_advisory 3 true false :client_id 16
 run L2_none 0 true false :client_id 16
 run hot_account 3 true true :client_id 16
 run same_branch_no 3 true false 0 16
 run single_client 3 true false :client_id 1
done
"$B/psql.exe" $P -Atc "select 'deadlocks',deadlocks from pg_stat_database where datname='postgres'" -c "select 'unbalanced', count(*) from (select sum(amount) from journal_lines group by entry_id having sum(amount)<>0) x" -c "select 'seq/ledger mismatch',count(*) from stock_balances b left join lateral (select seq,on_hand_after,value_after from stock_movements m where m.company_id=b.company_id and m.warehouse_id=b.warehouse_id and m.variant_id=b.variant_id order by seq desc limit 1) m on true where b.seq>0 and (m.seq<>b.seq or m.on_hand_after<>b.on_hand or m.value_after<>b.value)" -c "select 'gaps', count(*) from (select branch_id,max(no)-count(*) g from invoices group by 1) z where g<>0" -c "select 'HOT%', round(100.0*n_tup_hot_upd/nullif(n_tup_upd,0)) from pg_stat_user_tables where relname='stock_balances'"
