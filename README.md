# Pedidos Fenix

Panel embebible para gestionar los pedidos que recibe el agente de IA de Fénix
Carnes. Está construido con Next.js 16, Supabase y Vercel.

## Stack

- Next.js App Router, React, TypeScript y Tailwind CSS.
- Supabase para PostgreSQL y autenticación SSR con cookies.
- Vercel para compilación y despliegue conectado a GitHub.
- Panel responsive preparado para mostrarse como página embebida en GoHighLevel.

## Estado funcional

- `/dashboard` incluye la base visual del centro de pedidos, búsqueda, filtros,
  detalle y avance local de estados.
- Los pedidos actuales son datos demostrativos y los cambios no se persisten.
- La autenticación SSR existente de Supabase protege el panel.
- Si las variables de Supabase no están configuradas, el panel entra en modo
  demostración y solo muestra los registros ficticios incluidos en el código.
- La respuesta de `/dashboard` permite ser embebida por dominios de HighLevel y
  LeadConnector mediante `frame-ancestors`.

El próximo paso de datos debe definir el contrato que enviará el agente de IA,
las tablas de pedidos y sus políticas RLS antes de conectar información real.

## Configuración local

1. Copia `.env.example` como `.env.local`.
2. Completa `NEXT_PUBLIC_SUPABASE_URL` y `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`.
   Si conectarás GoHighLevel, completa también `GHL_PRIVATE_INTEGRATION_TOKEN`.
   Para recibir pedidos por API agrega `SUPABASE_SECRET_KEY` y un valor aleatorio
   largo en `ORDERS_INGEST_SECRET`. Ambas variables son exclusivas del servidor.
3. Instala las dependencias con `npm install`.
4. Inicia el proyecto con `npm run dev`.

La operación usa el proyecto remoto de Supabase `hzyzafnkxumfvfdtpkcn`
(`Pedidos Fenix`). Las tablas, las políticas por segmento y los usuarios del
panel ya existen en ese proyecto.

## Base de datos y administrador

La migración de `supabase/migrations/` crea clientes, rutas, productos, precios,
pedidos, partidas, adjuntos e historial de estados. Todas las tablas públicas
tienen RLS y solo admiten usuarios incluidos en `admin_users`.

Después de crear el usuario administrador en Supabase Auth, habilítalo una sola
vez desde el editor SQL:

```sql
insert into public.admin_users (user_id)
select id from auth.users where email = 'administrador@empresa.com';
```

No existe registro público ni otros roles en la interfaz.

## Entrada de pedidos

El formulario o agente puede crear pedidos con `POST /api/orders`. Debe enviar
`Authorization: Bearer <ORDERS_INGEST_SECRET>` y un JSON con `source`,
`customer_type`, `customer` e `items`. Los pedidos del agente con confianza menor
a `0.9` quedan en revisión antes de incorporarse a la operación.

## Validación

```bash
npm run lint
npm run build
```

## Formularios mayoristas oficiales

Desde diciembre de 2026 los clientes mayoristas usan exclusivamente los formularios públicos del sistema:

- Pedidos de clientes registrados: `https://fenix-carniceria.vercel.app/pedido-mayorista`
- Registro o actualización de un negocio: `https://fenix-carniceria.vercel.app/registro-mayorista`

El formulario de pedidos identifica los establecimientos autorizados por teléfono, permite elegir cuando una persona atiende varios negocios y envía el pedido directamente al panel. Si el número no está registrado, dirige al formulario de registro; al terminar el registro, el cliente puede continuar inmediatamente al formulario de pedidos.

Las rutas antiguas de HighLevel se conservan únicamente como compatibilidad durante la transición. No deben compartirse con clientes ni usarse para configurar flujos nuevos.

## Compatibilidad con formularios antiguos de HighLevel

Las rutas `/api/webhooks/highlevel/mayorista-cliente` y
`/api/webhooks/highlevel/nuevo-mayorista` todavía reciben pedidos de los dos formularios heredados.
Requieren `Authorization: Bearer <ORDERS_INGEST_SECRET>`.
Consulta [la configuración y el mapeo de campos](docs/highlevel-webhooks.md).
Antes de activar los agentes, completa el [checklist de lanzamiento en GoHighLevel](docs/ghl-launch-checklist.md).
El texto original aparece en el detalle y la comanda como pedido por cotizar.

Los mayoristas que solicitan atención sin enviar formulario ingresan por
`/api/webhooks/ghl/wholesale-help-requests`. Se registran en una fila independiente,
sin productos, en **Mayoristas → Requiere ayuda** aunque exista un pedido abierto; el
pedido operativo no se modifica y la solicitud no pasa por el webhook minorista.

## Inscripción anticipada de mayoristas

`/registro-mayorista` es un formulario público para registrar o actualizar clientes antes de su primer pedido. La API normaliza el teléfono, identifica cada cliente por establecimiento (varios negocios pueden compartir teléfono), evita duplicados por negocio y correo, guarda el cliente en Supabase y usa el upsert oficial de HighLevel antes de agregar la etiqueta `cliente mayorista` sin reemplazar otras etiquetas.

Los usuarios del panel con acceso al segmento mayorista pueden consultar las inscripciones en `/clientes-mayoristas`. El estado de sincronización queda almacenado junto al cliente para detectar fallos de HighLevel sin perder el registro local.
