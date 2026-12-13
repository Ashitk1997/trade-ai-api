import { BadRequestException, Injectable, ServiceUnavailableException } from '@nestjs/common';

export interface BrokerServerSearchHit {
  company: string;
  servers: { name: string; hosts: string[] }[];
}

@Injectable()
export class BrokerServerSearchService {
  async search(company: string): Promise<BrokerServerSearchHit[]> {
    const query = company.trim();
    if (query.length < 2) {
      throw new BadRequestException('Enter at least 2 characters of the broker company name.');
    }

    let response: Response;
    try {
      const url = new URL('https://search.mtapi.io/Search');
      url.searchParams.set('company', query);
      response = await fetch(url, {
        signal: AbortSignal.timeout(12_000),
        headers: { Accept: 'application/json' },
        cache: 'no-store',
      });
    } catch {
      throw new ServiceUnavailableException('Broker search is temporarily unavailable.');
    }

    if (!response.ok) {
      throw new ServiceUnavailableException(`Broker search failed (HTTP ${response.status}).`);
    }

    const body = (await response.json()) as {
      result?: { company?: string; results?: { name?: string; access?: string[] }[] }[];
    };
    const rows = body.result ?? [];
    return rows
      .filter((row) => row.company && Array.isArray(row.results))
      .map((row) => ({
        company: String(row.company),
        servers: (row.results ?? [])
          .filter((entry) => entry.name)
          .map((entry) => ({
            name: String(entry.name),
            hosts: (entry.access ?? []).map(String),
          })),
      }));
  }
}
