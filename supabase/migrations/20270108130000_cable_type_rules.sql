-- Reglas ITR de los cinco tipos de cable en la org del catálogo (de ahí las copia cada org al importar plantillas).
-- El tipo único «CBL» pedía las mismas ocho plantillas a cualquier cable (alta tensión a un par de instrumentos).
-- Solo toca «CommUp Catálogo»; en cualquier otra BD no hace nada. Repetible: no pisa una regla ya decidida.
WITH org AS (SELECT id FROM public.organizations WHERE name = 'CommUp Catálogo'),
types(code, name) AS (VALUES
  ('CBL-MT', 'Cable de media tensión'), ('CBL-BT', 'Cable de baja tensión'), ('CBL-INS', 'Cable de instrumentación'),
  ('CBL-FO', 'Cable de fibra óptica'), ('CBL-DAT', 'Cable de datos'))
INSERT INTO public.equipment_types (org_id, code, name, category)
SELECT org.id, types.code, types.name, 'Cables' FROM org CROSS JOIN types
ON CONFLICT (org_id, code) DO NOTHING;

WITH org AS (SELECT id FROM public.organizations WHERE name = 'CommUp Catálogo'),
rules(type_code, itr_code, reason) AS (VALUES
  ('CBL-MT', 'E01A', 'Construcción del cable de más de 1000 V: ruta, soportes, terminales y puesta a tierra.'),
  ('CBL-MT', 'E29A', 'Prueba de alto potencial en corriente continua.'),
  ('CBL-BT', 'E02A', 'Construcción del cable de menos de 1000 V.'),
  ('CBL-BT', 'E38A', 'Registro de aislamiento (megger) y continuidad.'),
  ('CBL-INS', 'I01A', 'Construcción del cable de instrumentación, con continuidad por conductor y pantalla.'),
  ('CBL-FO', 'T03A', 'Construcción de fibra óptica, con OTDR y pérdida de inserción.'),
  ('CBL-DAT', 'T07A', 'Construcción de cable de cobre LAN categoría 6.'))
INSERT INTO public.equipment_type_templates (org_id, equipment_type_id, itr_template_id, status, source, reason, reviewed_at)
SELECT org.id, et.id, t.id, 'accepted', 'manual', rules.reason, now()
FROM org
JOIN rules ON true
JOIN public.equipment_types et ON et.org_id = org.id AND et.code = rules.type_code
JOIN public.itr_templates t ON t.org_id = org.id AND t.code = rules.itr_code AND t.is_active
ON CONFLICT (org_id, equipment_type_id, itr_template_id) DO NOTHING;
