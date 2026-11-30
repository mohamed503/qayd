INSERT INTO auth.users (id, email) VALUES
  ('11111111-1111-4111-8111-111111111111', 'b1-owner1@example.test'),
  ('11111111-1111-4111-8111-222222222222', 'b1-owner2@example.test');

INSERT INTO public.projects (id, owner_id, slug, name) VALUES
  ('22222222-2222-4222-8222-111111111111', '11111111-1111-4111-8111-111111111111', 'b1-p1', 'B1 P1'),
  ('22222222-2222-4222-8222-222222222222', '11111111-1111-4111-8111-222222222222', 'b1-p2', 'B1 P2');

INSERT INTO public.products (id, project_id, name, price_lyd) VALUES
  ('33333333-3333-4333-8333-111111111111', '22222222-2222-4222-8222-111111111111', 'B1 Prod1', 25.000),
  ('33333333-3333-4333-8333-222222222222', '22222222-2222-4222-8222-222222222222', 'B1 Prod2', 30.000);

SET ROLE service_role;
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', false);

DO $$
DECLARE
  v_p1 UUID := '22222222-2222-4222-8222-111111111111';
  v_prod1 UUID := '33333333-3333-4333-8333-111111111111';
  v_prod2 UUID := '33333333-3333-4333-8333-222222222222';
  v_var1 UUID := '44444444-4444-4444-8444-111111111111';
  v_var_cross UUID := '44444444-4444-4444-8444-222222222222';
  v_cnt INT;
BEGIN
  -- 1. الإدخال الصحيح لمتغير داخل نفس المشروع ينجح مع attributes غير فارغة
  PERFORM public.save_tenant_variants_atomic(
    v_p1,
    jsonb_build_object(
      'categories', '[]'::jsonb,
      'productAttributes', '[]'::jsonb,
      'productVariants', jsonb_build_array(
        jsonb_build_object(
          'id', v_var1,
          'productId', v_prod1,
          'sku', 'B1-SKU-1',
          'label', 'أحمر / M',
          'attributes', jsonb_build_object('color', 'red', 'size', 'M'),
          'price', 25,
          'cost', 10,
          'minStock', 1,
          'isActive', true
        )
      )
    )
  );

  SELECT COUNT(*) INTO v_cnt FROM public.product_variants WHERE id = v_var1 AND project_id = v_p1;
  IF v_cnt <> 1 THEN
    RAISE EXCEPTION 'ASSERT: B1 variant was not inserted';
  END IF;

  -- 2. متغير لمنتج من مشروع آخر يُرفض بـ CROSS_TENANT_VARIANT_PRODUCT_FORBIDDEN
  BEGIN
    PERFORM public.save_tenant_variants_atomic(
      v_p1,
      jsonb_build_object(
        'categories', '[]'::jsonb,
        'productAttributes', '[]'::jsonb,
        'productVariants', jsonb_build_array(
          jsonb_build_object(
            'id', v_var_cross,
            'productId', v_prod2,
            'sku', 'B1-CROSS',
            'label', 'عابر',
            'attributes', jsonb_build_object('size', 'XL'),
            'price', 30,
            'cost', 12,
            'minStock', 0,
            'isActive', true
          )
        )
      )
    );
    RAISE EXCEPTION 'ASSERT: B1 cross-tenant variant product must be rejected';
  EXCEPTION
    WHEN OTHERS THEN
      IF SQLERRM NOT ILIKE '%CROSS_TENANT_VARIANT_PRODUCT_FORBIDDEN%' THEN
        RAISE EXCEPTION 'ASSERT: expected CROSS_TENANT_VARIANT_PRODUCT_FORBIDDEN, got %', SQLERRM;
      END IF;
  END;
END $$;
