import { Body, Controller, Get, Header, Param, Post, Query, Req } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { Request } from 'express';
import { RazorpayGatewayService } from './gateways/razorpay-gateway.service';
import { publicApiBase } from './public-api-base.util';

/**
 * Public pages for the mobile in-app browser (no Bearer token there). The pay page is guarded by
 * an HMAC in its URL; the callback trusts nothing but Razorpay's payment signature.
 */
@Controller('billing/razorpay-checkout')
export class RazorpayCheckoutController {
  constructor(private readonly razorpay: RazorpayGatewayService) {}

  @Get('pay/:orderId')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  async pay(@Req() request: Request, @Param('orderId') orderId: string, @Query('t') token?: string) {
    const page = await this.razorpay.renderCheckoutPage(orderId, token, publicApiBase(request));
    return page.html;
  }

  @SkipThrottle()
  @Post('callback')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  async callback(@Body() body: Record<string, unknown>) {
    const page = await this.razorpay.handleCheckoutCallback(body ?? {});
    return page.html;
  }
}
