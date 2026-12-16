import { ConfigService } from '@nestjs/config';

/** INDIA_ACCESS=all: customers may use India auto trade. Until then only admins may. */
export function isIndiaOpen(config?: ConfigService): boolean {
  return config?.get<string>('INDIA_ACCESS')?.trim().toLowerCase() === 'all';
}
