export type CustomerType = "retail" | "wholesale";

export type FormSubmissionAlert = {
  id: string;
  formType: "wholesale_registration" | "wholesale_order" | "wholesale_payment";
  submittedAt: string;
  businessName?: string;
  phone?: string;
  errorMessage: string;
};

export type OrderStatus =
  | "needs_review"
  | "received"
  | "quoted"
  | "confirmed"
  | "preparing"
  | "ready"
  | "dispatched"
  | "delivered"
  | "cancelled"
  | "incident";

export type OrderItem = {
  id: string;
  productName: string;
  quantity: number;
  unit: string;
  displayUnit?: string;
  actualQuantity?: number;
  preparation?: string;
  notes?: string;
  unitPrice: number;
  prepared?: boolean;
};

export type Order = {
  id: string;
  orderNumber: string;
  customerType: CustomerType;
  customer: string;
  businessName?: string;
  phone: string;
  receivedAt: string;
  deliveryDate: string;
  fulfillment: "delivery" | "pickup";
  address: string;
  route: string;
  source: "form" | "agent" | "manual";
  createdBy?: string;
  paymentMethod?: string;
  paymentStatus: string;
  deliveryFee: number;
  adjustments: number;
  total: number;
  status: OrderStatus;
  items: OrderItem[];
  formData?: { form: string; order_text?: string; tax_id?: string; billing?: string; maps_url?: string; receiver_phone?: string; payment_proof?: string; payment_proofs?: string[]; contact_id?: string; location_id?: string; conversation_id?: string; conversation_url?: string };
  highLevel?: { contactId?: string; locationId?: string; conversationId?: string; conversationUrl?: string };
  helpRequest?: boolean;
  helpCategory?: "payment_proof" | "return_adjustment" | "delivery_request" | "order_assistance" | "customer_help";
  helpReason?: string;
  helpAttachmentUrl?: string;
  helpAttachmentUrls?: string[];
  isTest?: boolean;
  notes?: string;
  deletedAt?: string;
};
