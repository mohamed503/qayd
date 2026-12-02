# R4-07: خطط التنفيذ `EXPLAIN (ANALYZE, BUFFERS)` على حجم L (~913 ألف حركة)

## 1. رصيد متغير في كل المخازن (stock_balances_variant_idx)
```text
Index Scan using stock_balances_variant_idx on stock_balances  (cost=0.42..13.75 rows=4 width=77) (actual time=0.014..0.018 rows=2 loops=1)
  Index Cond: ((company_id = '00000000-0000-7000-8000-000000001000'::uuid) AND (variant_id = '6654c734-ccab-8f44-0ff0-825eb443dc7f'::uuid))
  Buffers: shared hit=5
Planning:
  Buffers: shared hit=12
Planning Time: 0.094 ms
Execution Time: 0.029 ms
```

## 2. بطاقة الصنف تنازلياً (stock_movements PK)
```text
Limit  (cost=0.42..27.95 rows=12 width=102) (actual time=0.012..0.030 rows=16 loops=1)
  Buffers: shared hit=14
  ->  Index Scan Backward using stock_movements_pkey on stock_movements  (cost=0.42..27.95 rows=12 width=102) (actual time=0.012..0.028 rows=16 loops=1)
        Index Cond: ((company_id = '00000000-0000-7000-8000-000000001000'::uuid) AND (warehouse_id = '00000000-0000-7000-8000-000000001031'::uuid) AND (variant_id = '6654c734-ccab-8f44-0ff0-825eb443dc7f'::uuid))
        Buffers: shared hit=14
Planning:
  Buffers: shared hit=34
Planning Time: 0.116 ms
Execution Time: 0.040 ms
```

## 3. البحث بالباركود (variant_barcodes PK)
```text
Index Scan using variant_barcodes_pkey on variant_barcodes  (cost=0.28..8.30 rows=1 width=62) (actual time=0.007..0.007 rows=1 loops=1)
  Index Cond: ((company_id = '00000000-0000-7000-8000-000000001000'::uuid) AND (barcode = 'BC1'::text))
  Buffers: shared hit=3
Planning:
  Buffers: shared hit=34
Planning Time: 0.115 ms
Execution Time: 0.012 ms
```

## 4. الدفعات القريبة الانتهاء (lots_expiry_idx)
```text
Limit  (cost=0.15..8.17 rows=1 width=172) (actual time=0.005..0.005 rows=0 loops=1)
  Buffers: shared hit=1
  ->  Index Scan using lots_expiry_idx on lots  (cost=0.15..8.17 rows=1 width=172) (actual time=0.004..0.004 rows=0 loops=1)
        Index Cond: ((company_id = '00000000-0000-7000-8000-000000001000'::uuid) AND (expiry_date <= (CURRENT_DATE + 30)))
        Buffers: shared hit=1
Planning:
  Buffers: shared hit=125
Planning Time: 0.239 ms
Execution Time: 0.014 ms
```

## 5. البحث بالسيريال/IMEI (serial_identifiers_company_id_value_key)
```text
Index Scan using serial_identifiers_company_id_value_key on serial_identifiers  (cost=0.15..8.17 rows=1 width=96) (actual time=0.005..0.006 rows=1 loops=1)
  Index Cond: ((company_id = '00000000-0000-7000-8000-000000001000'::uuid) AND (value = 'PERFSN0'::text))
  Buffers: shared hit=2
Planning:
  Buffers: shared hit=48
Planning Time: 0.091 ms
Execution Time: 0.010 ms
```

## 6. التوفر في الفروع الأخرى (branch_warehouses + stock_balances)
```text
Limit  (cost=17.70..17.70 rows=1 width=48) (actual time=0.107..0.115 rows=50 loops=1)
  Buffers: shared hit=102
  ->  Sort  (cost=17.70..17.70 rows=1 width=48) (actual time=0.106..0.110 rows=50 loops=1)
        Sort Key: br.id
        Sort Method: quicksort  Memory: 28kB
        Buffers: shared hit=102
        ->  Nested Loop Left Join  (cost=4.31..17.69 rows=1 width=48) (actual time=0.025..0.095 rows=50 loops=1)
              Buffers: shared hit=102
              ->  Bitmap Heap Scan on branches br  (cost=4.16..9.51 rows=1 width=64) (actual time=0.012..0.019 rows=50 loops=1)
                    Recheck Cond: (company_id = '00000000-0000-7000-8000-000000001000'::uuid)
                    Filter: (status = 'active'::text)
                    Heap Blocks: exact=1
                    Buffers: shared hit=2
                    ->  Bitmap Index Scan on branches_code_key  (cost=0.00..4.16 rows=2 width=0) (actual time=0.006..0.006 rows=50 loops=1)
                          Index Cond: (company_id = '00000000-0000-7000-8000-000000001000'::uuid)
                          Buffers: shared hit=1
              ->  Index Only Scan using branch_warehouses_pkey on branch_warehouses bw  (cost=0.15..8.17 rows=1 width=32) (actual time=0.001..0.001 rows=1 loops=50)
                    Index Cond: ((company_id = '00000000-0000-7000-8000-000000001000'::uuid) AND (branch_id = br.id))
                    Heap Fetches: 50
                    Buffers: shared hit=100
Planning:
  Buffers: shared hit=10
Planning Time: 0.147 ms
Execution Time: 0.133 ms
```
