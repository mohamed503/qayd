create extension if not exists btree_gist;
create function uuid7() returns uuid language sql volatile as $$ select encode(set_bit(set_bit(overlay(uuid_send(gen_random_uuid()) placing substring(int8send((extract(epoch from clock_timestamp())*1000)::bigint) from 3) from 1 for 6),52,1),53,1),'hex')::uuid $$;
create schema app;
create function app.company_id() returns uuid language sql stable as $$ select nullif(current_setting('app.company_id',true),'')::uuid $$;
create table warehouses(company_id uuid, id uuid, rev bigint default 0, primary key(company_id,id));
create table stock_balances(company_id uuid, warehouse_id uuid, variant_id uuid, on_hand numeric(14,3) not null, reserved numeric(14,3) not null default 0, value numeric(18,4) not null, seq bigint not null default 0,
 primary key(company_id,warehouse_id,variant_id), check(on_hand>=0), check(reserved between 0 and on_hand), check(on_hand<>0 or value=0)) with (fillfactor=80);
create table stock_movements(company_id uuid, id uuid, warehouse_id uuid, variant_id uuid, seq bigint, document_id uuid, qty numeric(14,3), value numeric(18,4), on_hand_after numeric(14,3), value_after numeric(18,4), primary key(company_id,id), unique(company_id,warehouse_id,variant_id,seq));
create table operations(company_id uuid, operation_id uuid, type text, request_hash bytea, actor uuid, result_id uuid, committed_at timestamptz default now(), primary key(company_id,operation_id));
create table invoices(company_id uuid, id uuid, branch_id uuid, no bigint, operation_id uuid, total numeric(18,3), at timestamptz default now(), primary key(company_id,id), unique(company_id,branch_id,no));
create table invoice_lines(company_id uuid, invoice_id uuid, line int, variant_id uuid, qty numeric(14,3), price numeric(18,3), cost numeric(18,4), primary key(company_id,invoice_id,line));
create table journal_entries(company_id uuid, id uuid, entry_date date, operation_id uuid, source uuid, primary key(company_id,id));
create table journal_lines(company_id uuid, entry_id uuid, line int, account_id uuid, entry_date date, amount numeric(18,3) not null check(amount<>0), branch_id uuid not null, party_id uuid, primary key(company_id,entry_id,line));
create index on journal_lines(company_id,account_id,entry_date,entry_id,line);
create table audit_events(company_id uuid, id uuid, operation_id uuid, actor uuid, action text, at timestamptz default now(), primary key(company_id,id));
create table outbox(company_id uuid, id uuid, operation_id uuid, topic text, available_at timestamptz default now(), status text default 'pending', primary key(company_id,id));
create index on outbox(available_at,company_id) where status='pending';
create table doc_counters(company_id uuid, branch_id uuid, next bigint, primary key(company_id,branch_id)) with (fillfactor=50);
create table account_balances(company_id uuid, account_id uuid, bal numeric(18,3), primary key(company_id,account_id)) with (fillfactor=50);
create function chk_entry() returns trigger language plpgsql as $$ declare s numeric; n int; begin select sum(amount),count(*) into s,n from journal_lines where company_id=new.company_id and entry_id=new.id; if s<>0 or n<2 then raise exception 'UNBALANCED'; end if; return null; end $$;
create constraint trigger t_bal after insert on journal_entries deferrable initially deferred for each row execute function chk_entry();
insert into warehouses select md5('c1')::uuid, md5('w1')::uuid;
insert into stock_balances select md5('c1')::uuid,md5('w1')::uuid,md5('v'||g)::uuid,1000000,0,6000000,0 from generate_series(1,2000) g;
insert into doc_counters select md5('c1')::uuid, md5('b'||g)::uuid,1 from generate_series(0,31) g;
insert into account_balances select md5('c1')::uuid, md5('a'||g)::uuid,0 from generate_series(1,6) g;
create function sale(lockm int, env bool, hot bool, br int, nlines int, op uuid default null, withledger bool default true) returns uuid language plpgsql as $$
declare c uuid:=md5('c1')::uuid; w uuid:=md5('w1')::uuid; inv uuid:=uuid7(); je uuid:=uuid7(); o uuid:=coalesce(op,uuid7()); b uuid:=md5('b'||br)::uuid; r record; i int:=0; cost numeric:=0; cv numeric; n bigint; vs uuid[]; x uuid;
begin
 if env then insert into operations(company_id,operation_id,type,request_hash,actor,result_id) values(c,o,'pos.checkout',sha256(o::text::bytea),c,inv) on conflict do nothing; if not found then select result_id into x from operations where company_id=c and operation_id=o; return x; end if; end if;
 select array_agg(distinct md5('v'||(1+floor(random()*2000))::int)::uuid) into vs from generate_series(1,nlines);
 if lockm=1 then perform 1 from warehouses where company_id=c and id=w for update; elsif lockm=2 then perform 1 from warehouses where company_id=c and id=w for share; elsif lockm=3 then perform pg_advisory_xact_lock_shared(77); end if;
 for r in select * from stock_balances where company_id=c and warehouse_id=w and variant_id=any(vs) order by variant_id for update loop
  i:=i+1; if r.on_hand-r.reserved<1 then raise exception 'INSUFFICIENT'; end if;
  cv:=case when r.on_hand=1 then r.value else round(r.value/r.on_hand,3) end; cost:=cost+cv;
  update stock_balances set on_hand=on_hand-1,value=value-cv,seq=seq+1 where company_id=c and warehouse_id=w and variant_id=r.variant_id;
  insert into stock_movements values(c,uuid7(),w,r.variant_id,r.seq+1,inv,-1,-cv,r.on_hand-1,r.value-cv);
  insert into invoice_lines values(c,inv,i,r.variant_id,1,10,cv);
 end loop;
 if lockm=1 then update warehouses set rev=rev+1 where company_id=c and id=w; end if;
 if withledger then
 insert into journal_entries values(c,je,current_date,o,inv);
 insert into journal_lines values(c,je,1,md5('a1')::uuid,current_date,10*i,b,null),(c,je,2,md5('a2')::uuid,current_date,-10*i,b,null),(c,je,3,md5('a3')::uuid,current_date,cost,b,null),(c,je,4,md5('a4')::uuid,current_date,-cost,b,null);
 end if;
 if hot then update account_balances set bal=bal+1 where company_id=c and account_id=md5('a2')::uuid; end if;
 if env then insert into audit_events values(c,uuid7(),o,c,'pos.checkout'); insert into outbox(company_id,id,operation_id,topic) values(c,uuid7(),o,'receipt'); end if;
 update doc_counters set next=next+1 where company_id=c and branch_id=b returning next-1 into n;
 insert into invoices(company_id,id,branch_id,no,operation_id,total) values(c,inv,b,n,o,10*i);
 return inv; end $$;
create table rental_pool(id int primary key, capacity int);
create table occ(id bigserial primary key, unit int, pool int, qty int, p tstzrange, live bool default true, exclude using gist (unit with =, p with &&) where (live and unit is not null));
create index occ_pool on occ using gist(pool,p) where live;
insert into rental_pool values(1,500);
create function book_unit(u int, s timestamptz, h int) returns text language plpgsql as $$ begin insert into occ(unit,p) values(u,tstzrange(s,s+make_interval(hours=>h),'[)')); return 'ok'; exception when exclusion_violation then return 'taken'; end $$;
create function pool_peak(pl int, r tstzrange) returns int language sql stable as $$
 with o as (select greatest(lower(p),lower(r)) a, least(upper(p),upper(r)) b, qty from occ where pool=pl and live and p && r),
 e as (select a t, qty d, 1 k from o union all select b,-qty,0 from o)
 select coalesce(max(s),0)::int from (select sum(d) over(order by t,k rows unbounded preceding) s from e) z $$;
create function book_pool(pl int, s timestamptz, h int, q int) returns text language plpgsql as $$ declare cap int; r tstzrange:=tstzrange(s,s+make_interval(hours=>h),'[)'); begin select capacity into cap from rental_pool where id=pl for update; if pool_peak(pl,r)+q>cap then return 'full'; end if; insert into occ(pool,qty,p) values(pl,q,r); return 'ok'; end $$;
