B="/c/Program Files/PostgreSQL/16/bin"; S=C:/Users/HP/AppData/Local/Temp/qayd-r205-ssd
"$B/initdb.exe" -D $S -U postgres -A trust -E UTF8 --locale=C >/dev/null 2>&1
cat >> $S/postgresql.conf <<'X'
port=55445
listen_addresses='127.0.0.1'
shared_buffers=1GB
max_wal_size=1500MB
checkpoint_timeout=20min
max_connections=120
random_page_cost=1.1
X
"$B/pg_ctl.exe" -D $S -l $S/log.txt -w start >/dev/null 2>&1 </dev/null
"$B/psql.exe" -p 55445 -h 127.0.0.1 -U postgres -q -v ON_ERROR_STOP=1 -f D:/qayd-r205/schema.sql && echo schema ok
"$B/psql.exe" -p 55445 -h 127.0.0.1 -U postgres -Atc "select sale(3,true,false,0,10); select count(*) from journal_lines"
