import { Types } from 'mongoose';
import { InvoiceService } from './invoice.service';
import { financialYearOf, formatInvoiceNo } from './invoice.util';

describe('invoice numbering', () => {
  it('uses the Indian financial year in IST', () => {
    expect(financialYearOf(new Date('2026-04-01T00:30:00+05:30'))).toBe('2026-27');
    expect(financialYearOf(new Date('2026-03-31T23:30:00+05:30'))).toBe('2025-26');
    // 31 Mar 20:00 UTC is already 1 Apr in IST.
    expect(financialYearOf(new Date('2027-03-31T20:00:00Z'))).toBe('2027-28');
    expect(formatInvoiceNo('2026-27', 7)).toBe('TNA/2026-27/0007');
  });
});

describe('InvoiceService', () => {
  function build() {
    const store: Array<Record<string, unknown>> = [];
    let seq = 0;
    const lean = <T>(v: T) => ({ lean: () => ({ exec: async () => v }) });
    const invoices = {
      findOne: jest.fn((q: { sourceKey: string }) => lean(store.find((r) => r.sourceKey === q.sourceKey) ?? null)),
      findById: jest.fn((id: string) => lean(store.find((r) => String(r._id) === id) ?? null)),
      create: jest.fn(async (doc: Record<string, unknown>) => {
        const row = { _id: new Types.ObjectId(), ...doc };
        store.push(row);
        return { toObject: () => row };
      }),
    };
    const counters = {
      findOneAndUpdate: jest.fn(() => {
        seq += 1;
        return lean({ seq });
      }),
    };
    const settings = { findById: jest.fn(() => lean({ name: 'Trade Nexus AI', address: 'Pune' })) };
    const plans = { getPlan: jest.fn(async (id: string) => ({ name: id === 'telegram_addon' ? 'Telegram Auto-Trade' : 'Pro' })) };
    const config = { get: () => undefined };
    const service = new InvoiceService(
      invoices as never,
      counters as never,
      settings as never,
      {} as never,
      plans as never,
      config as never,
    );
    return { service, store, counters };
  }

  const userId = new Types.ObjectId();
  const payment = {
    _id: new Types.ObjectId(),
    userId,
    userEmail: 'a@b.com',
    planId: 'telegram_addon',
    kind: 'addon' as const,
    amountInr: 2100,
    amountUsd: 25,
    payerName: 'Ashit',
    utr: '412345678901',
    reviewedAt: new Date('2026-12-12T10:00:00+05:30'),
  };

  it('issues a numbered UPI invoice with a seller snapshot, once per payment', async () => {
    const { service, store, counters } = build();
    const first = await service.issueForPayment(payment, { end: new Date('2027-01-12') });
    const again = await service.issueForPayment(payment);
    expect(first).toMatchObject({
      invoiceNo: 'TNA/2026-27/0001',
      customerName: 'Ashit',
      description: 'Telegram Auto-Trade (add-on)',
      amountInr: 2100,
      method: 'upi',
      source: 'payment',
      utr: '412345678901',
      seller: { name: 'Trade Nexus AI', address: 'Pune' },
    });
    expect(again.invoiceNo).toBe(first.invoiceNo);
    expect(store).toHaveLength(1);
    expect(counters.findOneAndUpdate).toHaveBeenCalledTimes(1); // no number used by the retry
  });

  it('issues ₹0 complimentary invoices with the next number', async () => {
    const { service } = build();
    await service.issueForPayment(payment);
    const free = await service.issueComplimentary({
      userId: String(userId),
      customerEmail: 'a@b.com',
      kind: 'plan',
      planId: 'pro',
      note: 'Owner added 7 day(s)',
    });
    expect(free).toMatchObject({
      invoiceNo: 'TNA/2026-27/0002',
      amountInr: 0,
      method: 'complimentary',
      source: 'owner_grant',
      description: 'Pro (plan) — complimentary',
    });
  });

  it('issues one ₹0 signup invoice per customer, even when called twice', async () => {
    const { service } = build();
    const input = { userId: String(userId), customerEmail: 'a@b.com', planId: 'pro', periodStart: new Date() };
    const first = await service.issueSignup(input);
    const again = await service.issueSignup(input);
    expect(first).toMatchObject({ amountInr: 0, method: 'complimentary', source: 'owner_grant', sourceKey: `signup:${String(userId)}`, note: 'Free plan on signup' });
    expect(again.invoiceNo).toBe(first.invoiceNo);
  });

  it('lets a customer read only their own invoice; the owner reads any', async () => {
    const { service } = build();
    const inv = await service.issueForPayment(payment);
    const id = String(inv._id);
    await expect(service.getForViewer({ id: String(userId) }, id)).resolves.toMatchObject({ invoiceNo: inv.invoiceNo });
    await expect(service.getForViewer({ id: new Types.ObjectId().toHexString() }, id)).rejects.toThrow('another account');
    await expect(
      service.getForViewer({ id: new Types.ObjectId().toHexString(), role: 'super_admin' }, id),
    ).resolves.toMatchObject({ invoiceNo: inv.invoiceNo });
  });
});
