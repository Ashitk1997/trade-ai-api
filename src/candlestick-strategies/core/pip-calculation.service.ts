import { Injectable } from '@nestjs/common';
import { MetaRpcSymbolSpec } from '../../brokers/metarpc.types';
import * as Pip from './pip-calculation.util';

@Injectable()
export class PipCalculationService {
  getPipSize(symbol: string, broker?: string, override?: number, spec?: MetaRpcSymbolSpec): number {
    return Pip.getPipSize(symbol, broker, override, spec);
  }

  calculatePipDistance(symbol: string, pips: number, pipSize?: number): number {
    return Pip.calculatePipDistance(symbol, pips, pipSize);
  }

  calculatePriceDifference(_symbol: string, price1: number, price2: number): number {
    return Math.abs(price1 - price2);
  }

  calculatePipsFromPriceDifference(symbol: string, difference: number, pipSize?: number): number {
    return Pip.priceDifferenceToPips(symbol, difference, pipSize);
  }

  formatPrice(symbol: string, price: number): number {
    return Pip.formatPrice(symbol, price);
  }

  formatPriceString(symbol: string, price: number): string {
    return Pip.formatPriceString(symbol, price);
  }

  priceDifferenceToPips(symbol: string, difference: number, pipSize?: number): number {
    return Pip.priceDifferenceToPips(symbol, difference, pipSize);
  }

  priceDisplayDigits(symbol: string): number {
    return Pip.priceDisplayDigits(symbol);
  }

  pipRuleCaption(symbol?: string): string {
    return Pip.pipRuleCaption(symbol);
  }

  validatePipConfig(symbol: string, pipSize: number): boolean {
    return Boolean(symbol?.trim()) && Number.isFinite(pipSize) && pipSize > 0;
  }
}