import { Underlying } from '../broker/broker.types';

/**
 * Brokerage and taxes for index options, rates of April 2026. Percentages are of the premium value.
 * Today's rates are used for old trades too, like today's lot size, so a result says what it would cost now.
 */
const BROKERAGE_PER_ORDER = 20;
const STT_SELL = 0.0015;
const EXCHANGE = { NSE: 0.0003553, BSE: 0.000325 };
const SEBI = 0.000001;
const STAMP_BUY = 0.00003;
const GST = 0.18;

/** Cost in rupees of buying options with one order for `bought` rupees and selling them with one order for each of `sales`. */
export function optionCharges(underlying: Underlying, bought: number, sales: number[]): number {
  const sold = sales.reduce((sum, value) => sum + value, 0);
  const taxable = BROKERAGE_PER_ORDER * (1 + sales.length)
    + (bought + sold) * (EXCHANGE[underlying === 'SENSEX' ? 'BSE' : 'NSE'] + SEBI);
  const total = taxable * (1 + GST) + sold * STT_SELL + bought * STAMP_BUY;
  return Math.round(total * 100) / 100;
}
