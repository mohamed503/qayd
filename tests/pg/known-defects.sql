DO $$
DECLARE
  v_uid UUID := '11111111-1111-4111-8111-111111111111';
  v_pid UUID := '22222222-2222-4222-8222-222222222222';
  v_prod_id UUID := '33333333-3333-4333-8333-333333333333';
  v_var_id UUID := '44444444-4444-4444-8444-444444444444';
  v_payload JSONB;
BEGIN
  INSERT INTO auth.users (id, email)
  VALUES (v_uid, 'f2-repro@example.test')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.projects (id, owner_id, slug, name)
  VALUES (v_pid, v_uid, 'f2-repro-slug', 'F2 Repro Project')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.products (id, project_id, name, price_lyd)
  VALUES (v_prod_id, v_pid, 'F2 Repro Product', 25.000)
  ON CONFLICT (id) DO NOTHING;

  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config(
    'request.jwt.claims',
    json_build_object('role', 'service_role', 'sub', v_uid::text)::text,
    true
  );

  v_payload := jsonb_build_object(
    'categories', '[]'::jsonb,
    'productAttributes', '[]'::jsonb,
    'productVariants', jsonb_build_array(
      jsonb_build_object(
        'id', v_var_id,
        'productId', v_prod_id,
        'sku', 'SKU-F2-1',
        'label', 'كبير',
        'attributes', jsonb_build_object('size', 'L'),
        'price', 30,
        'cost', 12,
        'minStock', 1,
        'isActive', true
      )
    )
  );

  BEGIN
    PERFORM public.save_tenant_variants_atomic(v_pid, v_payload);
    RAISE EXCEPTION 'F2_NOT_REPRODUCED: save_tenant_variants_atomic succeeded unexpectedly';
  EXCEPTION
    WHEN OTHERS THEN
      IF SQLERRM ILIKE '%record "new" has no field "referred_by"%' THEN
        RAISE NOTICE 'KNOWN-DEFECT F2 REPRODUCED: %', SQLERRM;
      ELSE
        RAISE EXCEPTION 'UNEXPECTED_ERROR_INSTEAD_OF_F2: %', SQLERRM;
      END IF;
  END;
END $$;
