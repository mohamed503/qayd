-- أرقام المستندات (R2-03 §10، R2-05 §1): لكل فرع ونوع وسنة، قفل صف في نهاية المعاملة (L7) ⇒ بلا فجوات.
SET LOCAL ROLE qayd_owner;

CREATE TABLE app.document_counters (
  company_id uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  branch_id  uuid NOT NULL,
  doc_type   text NOT NULL CHECK (doc_type ~ '^[a-z_]{2,30}$'),
  year       smallint NOT NULL CHECK (year BETWEEN 2000 AND 2199),
  last_no    bigint NOT NULL CHECK (last_no > 0),
  PRIMARY KEY (company_id, branch_id, doc_type, year),
  FOREIGN KEY (company_id, branch_id) REFERENCES app.branches (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
) WITH (fillfactor = 50);

-- لا يرجع إلى الخلف ولا يقفز ولا يُحذف.
CREATE FUNCTION app_private.guard_counter() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF NEW.last_no <> (CASE TG_OP WHEN 'INSERT' THEN 1 ELSE OLD.last_no + 1 END) THEN
    RAISE EXCEPTION 'document counter moves by one' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.document_counters FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'branch_id', 'doc_type', 'year');
CREATE TRIGGER t30_step BEFORE INSERT OR UPDATE ON app.document_counters FOR EACH ROW EXECUTE FUNCTION app_private.guard_counter();
CREATE TRIGGER t40_keep BEFORE DELETE ON app.document_counters FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();

ALTER TABLE app.document_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.document_counters FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON app.document_counters FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()));

-- آخر قفل في الأمر. السنة يحددها الأمر من تاريخ الترحيل بتوقيت الشركة.
CREATE FUNCTION app_private.next_document_no(p_branch uuid, p_type text, p_year integer) RETURNS bigint
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v bigint;
BEGIN
  UPDATE app.document_counters c SET last_no = c.last_no + 1
  WHERE c.company_id = app.company_id() AND c.branch_id = p_branch AND c.doc_type = p_type AND c.year = p_year RETURNING c.last_no INTO v;
  IF v IS NULL THEN
    INSERT INTO app.document_counters AS c (company_id, branch_id, doc_type, year, last_no) VALUES (app.company_id(), p_branch, p_type, p_year, 1)
    ON CONFLICT (company_id, branch_id, doc_type, year) DO NOTHING RETURNING c.last_no INTO v;
    IF v IS NULL THEN -- سبقه آخر إلى الأول
      UPDATE app.document_counters c SET last_no = c.last_no + 1
      WHERE c.company_id = app.company_id() AND c.branch_id = p_branch AND c.doc_type = p_type AND c.year = p_year RETURNING c.last_no INTO v;
    END IF;
  END IF;
  RETURN v;
END $$;
