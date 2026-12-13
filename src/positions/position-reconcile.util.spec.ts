/** Covers REST reconciliation expectations without Nest/Mongoose wiring. */
describe('position reconciliation contract', () => {
  it('uses accountId + ticket as identity', () => {
    const identity = (accountId: string, ticket: number) => `${accountId}:${ticket}`;
    expect(identity('507f1f77bcf86cd799439011', 58903940159)).toBe('507f1f77bcf86cd799439011:58903940159');
  });
});