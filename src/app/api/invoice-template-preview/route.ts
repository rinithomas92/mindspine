import {currentUser} from '@/lib/auth';
import {invoiceSnapshot,listInvoiceTemplates} from '@/lib/invoice-templates';
import {renderInvoiceReport} from '@/lib/care-report';
import type {Invoice} from '@/lib/types';
export const runtime='nodejs';

export async function GET(request:Request){
  const user=await currentUser();
  if(!user)return Response.json({error:'Sign in required.'},{status:401});
  if(user.role!=='practitioner')return Response.json({error:'Template unavailable.'},{status:404});
  const templateId=new URL(request.url).searchParams.get('id')||'';
  const template=(await listInvoiceTemplates(user)).find(item=>item.id===templateId);
  if(!template)return Response.json({error:'Template unavailable.'},{status:404});
  const snapshot=await invoiceSnapshot(user.id);
  const sample:Invoice={id:'INV-PREVIEW',patient_id:'',appointment_id:'APT-PREVIEW',patient:'Sample Patient',service:'Sample Appointment',amount:150000,status:'unpaid',payment_reference:'',created_at:new Date().toISOString()};
  const {bytes}=await renderInvoiceReport(sample,snapshot,template);
  return new Response(new Uint8Array(bytes),{headers:{'Content-Type':'application/pdf','Content-Disposition':'inline; filename="invoice-template-preview.pdf"','Cache-Control':'private, no-store'}});
}
