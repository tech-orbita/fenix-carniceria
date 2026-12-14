# Webhooks heredados de HighLevel

Los formularios oficiales son ahora los del sistema:

- Pedidos: https://fenix-carniceria.vercel.app/pedido-mayorista
- Registro: https://fenix-carniceria.vercel.app/registro-mayorista

Los endpoints siguientes se mantienen únicamente para no perder envíos desde automatizaciones antiguas mientras se sustituyen sus enlaces. No deben usarse en integraciones nuevas ni compartirse como formularios oficiales.

- Formulario Mayorista Cliente: POST https://fenix-carniceria.vercel.app/api/webhooks/highlevel/mayorista-cliente
- Formulario Nuevo Mayorista: POST https://fenix-carniceria.vercel.app/api/webhooks/highlevel/nuevo-mayorista

En ambas acciones configurar Content-Type: application/json y Authorization: Bearer <ORDERS_INGEST_SECRET>. La clave debe coincidir con la variable del servidor. No poner secretos en la URL.

Configurar un flujo por formulario con disparador Form Submitted y filtro del formulario correspondiente. Mapear los valores usando el selector de campos de HighLevel: las capturas no contienen las claves internas de los campos personalizados. No escribir variables de plantilla adivinadas.

Cada workflow debe enviar únicamente los campos activos de su formulario. Puede usar las etiquetas originales o estas claves estables en Custom Data:

| Clave JSON | Nuevo Mayorista | Cliente Mayorista |
| --- | --- | --- |
| `business_name` | Nombre del Negocio | Nombre del establecimiento comercial |
| `phone` | Teléfono | Teléfono |
| `order_text` | Coloca tu Pedido | Coloca tu Pedido |
| `observations` | Observaciones Adicionales | Observaciones Adicionales |
| `payment_proof` | URL del comprobante de Pago | URL del comprobante de Pago |
| `customer_name` | Nombre | — |
| `tax_id` | Nit | — |
| `address` | Ingrese la Dirección de Entrega | — |

Además, ambos workflows heredados pueden enviar `submission_id`, `contactId`, `locationId`, `conversationId` y `conversationUrl` como metadatos técnicos. No usar `fulfillment_type`, `maps_url`, `zone`, `billing` ni `receiver_phone`: esos campos no forman parte de la compatibilidad vigente. Todos los pedidos de estos formularios se registran como domicilio.

El parser también acepta el payload nativo anidado de HighLevel (`contact.id`, `location.id`,
`conversation.id` y arreglos de `customData`/`customFields`). Aun así, el workflow debe enviar los
campos del formulario con sus etiquetas o con las claves estables de la tabla anterior.

`Nuevo Mayorista` normalmente envía negocio, NIT, teléfono, nombre, dirección y texto del pedido. Crea el cliente cuando no existe y actualiza su ficha cuando el establecimiento ya está registrado. `Cliente Mayorista` reutiliza la ficha registrada cuando encuentra el establecimiento; si no existe, crea una ficha provisional en `Sin clasificar` para que el pedido nunca se pierda. Un envío incompleto o sin texto de pedido también se conserva y aparece en `Requiere ayuda` con un renglón Comodín para que el equipo pueda completarlo.

El establecimiento identifica al mayorista; el teléfono es un dato de contacto y puede coincidir entre negocios sin mezclarlos. Por eso el nombre del establecimiento debe escribirse igual en los dos formularios.

No usar el ID de contacto como submission_id: el mismo contacto puede hacer varios pedidos. Con un identificador de envío se rechazan duplicados con 409; sin él, cada petición crea un pedido nuevo.

El texto libre queda íntegro en el detalle y la comanda, sin inventar productos, pesos o precios. Cada fragmento que no coincida con el catálogo se guarda en Comodín en vez de descartarse. La ruta no se toma del formulario: se asigna manualmente en la planilla y queda guardada para pedidos futuros del establecimiento. El comprobante se muestra como enlace y no acredita el pago. La app no descarga archivos externos. El original del webhook se conserva en `orders.source_payload.form_data.original_payload`.

El formulario oficial `/pedido-mayorista` es el canal para los pedidos enviados directamente por clientes. El panel permite crear pedidos manuales sin teléfono cuando el equipo de Fénix necesita transcribir una solicitud. Los formularios de HighLevel no deben seguir compartiéndose.

Verificación local: node --test --test-isolation=none tests/highlevel.test.mjs; npm run lint; npm run build.

Las variables del servidor y el despliegue de producción están activos. Queda realizar una prueba con un envío real de cada formulario. Los IDs opacos de customFields requieren mapearse mediante Custom Data con las claves de esta tabla.

## Pipeline Mayoristas

El token privado debe incluir `opportunities.readonly`, `opportunities.write` y, si se usará **Enviar resumen**, `conversations/message.write`. La app busca el pipeline `Mayoristas` y estas etapas por nombre: `Realizo Pedido`, `En Preparacion`, `Despachados`, `Requiere ayuda`, `Pendiente por Pago` y `Pago Realizado`. También se pueden fijar sus IDs con las variables `GHL_WHOLESALE_PIPELINE_ID` y `GHL_STAGE_*_ID` de `.env.example`.

- Un formulario aceptado crea o mueve la oportunidad a **Realizo Pedido**.
- El número generado por el sistema (`FEN-000000`) se guarda en el campo de contacto **Orden**. La app
  descubre ese campo por nombre o usa `GHL_ORDER_CUSTOM_FIELD_ID` cuando se configura explícitamente.
- Los botones mayoristas **En preparación**, **Requiere ayuda** y **Despachado** sincronizan la etapa equivalente.
- La pestaña **Cartera** sincroniza **Pendiente por Pago** y **Pago Realizado**.
- Cartera actualiza también el valor monetario de la oportunidad. Si existe un campo de contacto llamado
  **Valor del pedido** (o se configura `GHL_ORDER_TOTAL_CUSTOM_FIELD_ID`), guarda allí el total para que las
  automatizaciones de HighLevel puedan incluirlo. **Enviar resumen** manda además el recordatorio con valor
  y número de pedido directamente por WhatsApp.
- Los fallos de HighLevel no revierten el pedido: quedan registrados en los logs para reintento/configuración.
- Las solicitudes de atención de un mayorista llegan a `POST /api/webhooks/ghl/wholesale-help-requests`. El webhook siempre crea un registro independiente y sin productos en **Mayoristas → Requiere ayuda**, aunque el cliente ya tenga un pedido abierto. El pedido operativo permanece intacto, se conservan los datos de conversación y se evitan duplicados mediante `sourceEventId`.
- El workflow n8n separado recibe el evento en `/webhook/fenix-mayoristas-ayuda`, exige el encabezado `x-fenix-secret` y reenvía la solicitud al webhook de la aplicación usando `Authorization: Bearer <ORDERS_INGEST_SECRET>`.

Ejemplo de cuerpo para ayuda mayorista:

```json
{
  "locationId": "location-id",
  "contactId": "contact-id",
  "conversationId": "conversation-id",
  "sourceEventId": "message-or-event-id",
  "reason": "El cliente solicita atención humana.",
  "customer": {
    "name": "Nombre del contacto",
    "businessName": "Nombre del negocio",
    "phone": "+573001234567",
    "address": "Dirección del cliente",
    "neighborhood": "Barrio",
    "city": "Barranquilla"
  }
}
```

## Pipeline Minoristas

La app busca el pipeline `Minoristas` y estas etapas por nombre: `Realizo Pedido`, `En Preparacion`, `Despachados`, `Requiere ayuda`, `Pendiente por Pago` y `Pago`. Los IDs se pueden fijar con `GHL_RETAIL_PIPELINE_ID` y las variables `GHL_RETAIL_STAGE_*_ID` de `.env.example`.

- Cuando el agente registra un pedido nuevo, la oportunidad se crea o mueve a **Realizo Pedido**.
- Los botones **En preparación**, **Despachados** y **Requiere ayuda** mueven la oportunidad a la etapa equivalente.
- **Marcar como pagado** mueve a **Pago** y **Marcar pendiente** mueve a **Pendiente por Pago**.
- Las solicitudes de atención del agente llegan a `/api/webhooks/ghl/help-requests`, aparecen en **Requiere ayuda** y mueven allí la oportunidad. Siempre se guardan como una alerta independiente y sin productos; si el cliente tiene un pedido operativo, su estado, notas, productos y metadatos permanecen intactos.
- Los comprobantes, soportes o recibos de pago enviados por el chat deben invocar ese mismo endpoint con el motivo `El cliente envió un comprobante de pago para validar`. El flujo visual los distingue de una lista de mercado para que no se registren como productos. `sourceEventId` evita alertas duplicadas.
- Para mayoristas, el workflow `/webhook/fenix-mayoristas-ayuda` debe enviar además `attachmentUrl` y `attachmentType` cuando el mensaje incluya una imagen o documento. El caso aparece en **Mayoristas → Requiere ayuda** con acceso al archivo y el motivo `Revisar comprobante de pago`.
- Si la actualización local se guarda pero HighLevel falla, el panel muestra la advertencia sin perder el cambio del pedido.

La personalidad, el registro único del cliente y el workflow que marca `Registro Minorista Completo` están documentados en [agente-minorista.md](agente-minorista.md). Mantener `SEND_CONFIRMATION=false` en n8n evita que el agente y el flujo envíen dos confirmaciones por el mismo cambio.

