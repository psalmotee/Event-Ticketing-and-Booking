export class MockPaymentGateway {
  async charge({ shouldDecline = false } = {}) {
    return shouldDecline ? { success: false } : { success: true };
  }

  async refund({ amountCents } = {}) {
    return { success: true, refundedCents: amountCents };
  }
}

export function createMockPaymentGateway() {
  return new MockPaymentGateway();
}
