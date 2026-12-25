// POS-GUIDE-01: a posted sale opens the payment page with its invoice filled in. These are only
// starting values that the cashier sees and can change; the server checks invoice and amount.
export interface LinkedInvoice {
  invoice: string;
  amount: string;
}
export function invoiceFromLink(params: URLSearchParams): LinkedInvoice {
  const invoice = params.get('invoice') ?? '';
  const amount = params.get('amount') ?? '';
  return {
    invoice: /^[A-Za-z0-9/._-]{1,64}$/u.test(invoice) ? invoice : '',
    amount: /^\d{1,15}(\.\d{1,2})?$/u.test(amount) ? amount.replace(/\.0{1,2}$/u, '') : '',
  };
}
