import { hash } from 'bcryptjs';
import { ProfileService } from './profile.service';

function model(doc: Record<string, unknown>) {
  const updates: unknown[] = [];
  const lean = () => ({ exec: async () => ({ ...doc }) });
  return {
    updates,
    findById: jest.fn(() => ({
      select: () => ({
        lean,
        exec: async () => ({ ...doc, save: jest.fn(async function (this: Record<string, unknown>) { doc.passwordHash = this.passwordHash; }) }),
      }),
    })),
    updateOne: jest.fn(async (_filter: unknown, update: unknown) => { updates.push(update); return { acknowledged: true }; }),
  };
}

describe('ProfileService', () => {
  const id = '507f1f77bcf86cd799439011';

  it('saves filled fields, clears empty ones, and strips @ from Telegram', async () => {
    const users = model({ _id: id, email: 'a@b.com', role: 'user' });
    const service = new ProfileService(users as never);
    await service.update(id, { fullName: ' Asha Patil ', city: '', telegramUsername: '@asha_trades', timezone: 'Asia/Kolkata' });
    expect(users.updates[0]).toEqual({
      $set: { fullName: 'Asha Patil', telegramUsername: 'asha_trades', timezone: 'Asia/Kolkata' },
      $unset: { city: '' },
    });
  });

  it('rejects an unknown time zone and a future birth date', async () => {
    const service = new ProfileService(model({ _id: id }) as never);
    await expect(service.update(id, { timezone: 'Nowhere/City' })).rejects.toThrow('time zone');
    await expect(service.update(id, { dateOfBirth: '2999-01-01' })).rejects.toThrow('Date of birth');
  });

  it('changes the password only with the right current password', async () => {
    const doc: Record<string, unknown> = { _id: id, passwordHash: await hash('Old-Password-1!', 4) };
    const service = new ProfileService(model(doc) as never);
    await expect(service.changePassword(id, { currentPassword: 'wrong', newPassword: 'New-Password-1!' })).rejects.toThrow('Current password');
    await expect(service.changePassword(id, { currentPassword: 'Old-Password-1!', newPassword: 'Old-Password-1!' })).rejects.toThrow('different');
    await expect(service.changePassword(id, { currentPassword: 'Old-Password-1!', newPassword: 'New-Password-1!' })).resolves.toEqual({ ok: true });
    expect(doc.passwordHash).not.toBe(undefined);
  });

  it('refuses a photo that is not a real image', async () => {
    const service = new ProfileService(model({ _id: id }) as never);
    await expect(service.setAvatar(id, `data:image/png;base64,${Buffer.from('not an image').toString('base64')}`)).rejects.toThrow('JPG, PNG or WEBP');
  });
});
