-- PUB-ADM-IAM-001. Catalog only; no business role, assignment or permission grant.
INSERT INTO permissions(id,code,module,action,description,sensitive)
SELECT gen_random_uuid(),module||'.'||action,module,action,description,true
FROM (VALUES
  ('public.site','read','Read protected site publication configuration'),
  ('public.site','preview','Preview public site without persistence'),
  ('public.site','publish','Publish or unpublish site content'),
  ('public.product','read','Read protected product publication state'),
  ('public.product','preview','Preview product publication without persistence'),
  ('public.product','publish','Publish or unpublish public product fields'),
  ('public.sku','publish','Publish or unpublish public SKU visibility'),
  ('public.branch','read','Read protected branch publication state'),
  ('public.branch','preview','Preview public branch without persistence'),
  ('public.branch','publish','Publish or unpublish public branch fields'),
  ('public.price_policy','manage','Manage public price mode, list and branch scope')
) AS permission_catalog(module,action,description)
ON CONFLICT(code) DO NOTHING;
