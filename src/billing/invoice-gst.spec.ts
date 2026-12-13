jest.mock('@nestjs/common', () => {
  class HttpError extends Error {}
  return {
    Injectable: () => (target: Function) => target,
    Logger: class Logger { log() {} warn() {} error() {} },
    BadRequestException: HttpError,
    ForbiddenException: HttpError,
    NotFoundException: HttpError,
  };
});
jest.mock('@nestjs/config', () => ({ ConfigService: class ConfigService {} }));
jest.mock('@nestjs/mongoose', () => ({
  InjectModel: () => () => undefined,
  Prop: () => () => undefined,
  Schema: () => () => undefined,
  SchemaFactory: { createForClass: () => ({ index: () => undefined }) },
}));
jest.mock('../modules/platform/process-roles', () => ({ processHasRole: () => false }));
jest.mock('./billing-plan.service', () => ({ BillingPlanService: class BillingPlanService {} }));

import { InvoiceService } from './invoice.service';

function makeService(row: Record<string, unknown> | null) {
  const settingsModel = {
    findById: jest.fn(() => ({ lean: () => ({ exec: () => Promise.resolve(row) }) })),
    updateOne: jest.fn(() => ({ exec: () => Promise.resolve({}) })),
  };
  const config = { get: () => undefined };
  const svc = new InvoiceService({} as never, {} as never, settingsModel as never, {} as never, {} as never, config as never);
  return { svc, settingsModel };
}

const ON = { gstEnabled: true, gstin: '27ABCDE1234F1Z5', gstStateCode: '27', gstRatePercent: 18, sacCode: '998314' };

describe('InvoiceService GST', () => {
  it('adds no GST while GST is off', async () => {
    const { svc } = makeService(null);
    await expect(svc.quoteGst(8400, {})).resolves.toBeUndefined();
  });

  it('requires the buyer state while GST is on', async () => {
    const { svc } = makeService(ON);
    await expect(svc.quoteGst(8400, {})).rejects.toThrow('state');
  });

  it('adds IGST for another state', async () => {
    const { svc } = makeService(ON);
    await expect(svc.quoteGst(8400, { stateCode: '29' })).resolves.toMatchObject({ igstInr: 1512, totalInr: 9912 });
  });

  it('rejects a buyer GSTIN from a different state', async () => {
    const { svc } = makeService(ON);
    await expect(svc.quoteGst(8400, { stateCode: '29', gstin: '27ABCDE1234F1Z5' })).rejects.toThrow('different state');
  });

  it('refuses to turn GST on without a GSTIN', async () => {
    const { svc, settingsModel } = makeService(null);
    await expect(svc.updateSettings({ gstEnabled: true, sacCode: '998314' })).rejects.toThrow('GSTIN');
    expect(settingsModel.updateOne).not.toHaveBeenCalled();
  });

  it('refuses an invalid GSTIN', async () => {
    const { svc } = makeService(null);
    await expect(svc.updateSettings({ gstin: 'NOTAGSTIN' })).rejects.toThrow('GSTIN');
  });

  it('saves GST settings off by default, with the state taken from the GSTIN', async () => {
    const { svc, settingsModel } = makeService(null);
    await svc.updateSettings({ gstin: '29abcde1234f1z5', sacCode: '998314' });
    expect(settingsModel.updateOne).toHaveBeenCalledWith(
      { _id: 'default' },
      { $set: expect.objectContaining({ gstEnabled: false, gstin: '29ABCDE1234F1Z5', gstStateCode: '29' }) },
      { upsert: true },
    );
  });
});
