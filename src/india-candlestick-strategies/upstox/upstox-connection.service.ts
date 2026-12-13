import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { upstoxFetch } from './upstox-http.util';

@Injectable()
export class UpstoxConnectionService {
  private readonly logger = new Logger(UpstoxConnectionService.name);
  private cachedProfileName?: string;

  constructor(private readonly config: ConfigService) {}

  async status(_ownerId: string) {
    const token = this.accessTokenFromEnv();
    if (!token) {
      return {
        connected: false,
        profileName: undefined,
        lastError: 'Set UPSTOX_ANALYTICS_TOKEN in trade-ai-api/.env and restart the API.',
        connectedAt: undefined,
        source: 'env' as const,
      };
    }
    let profileName = this.cachedProfileName;
    if (!profileName) {
      try {
        profileName = await this.fetchProfile(token);
        this.cachedProfileName = profileName;
      } catch {
        profileName = 'Upstox analytics token';
      }
    }
    return {
      connected: true,
      profileName,
      lastError: '',
      connectedAt: undefined,
      source: 'env' as const,
    };
  }

  async connect(_ownerId: string, _accessToken: string) {
    const token = this.accessTokenFromEnv();
    if (!token) {
      throw new BadRequestException(
        'Upstox is configured via UPSTOX_ANALYTICS_TOKEN in trade-ai-api/.env — set it there and restart the API.',
      );
    }
    this.cachedProfileName = undefined;
    return this.status(_ownerId);
  }

  async disconnect(_ownerId: string) {
    throw new BadRequestException(
      'Upstox token is set in server .env (UPSTOX_ANALYTICS_TOKEN). Remove it from .env and restart to disconnect.',
    );
  }

  async requireAccessToken(_ownerId: string): Promise<string> {
    const token = this.accessTokenFromEnv();
    if (!token) {
      throw new BadRequestException(
        'Upstox not configured. Add UPSTOX_ANALYTICS_TOKEN=your-token to trade-ai-api/.env and restart the API.',
      );
    }
    return token;
  }

  private accessTokenFromEnv(): string | undefined {
    const token =
      this.config.get<string>('UPSTOX_ANALYTICS_TOKEN')?.trim()
      || this.config.get<string>('UPSTOX_ACCESS_TOKEN')?.trim()
      || this.config.get<string>('UPSTOX_DEV_ACCESS_TOKEN')?.trim();
    if (!token || token.length < 8) return undefined;
    return token;
  }

  private async fetchProfile(token: string): Promise<string> {
    try {
      const res = await upstoxFetch(
        'https://api.upstox.com/v2/user/profile',
        {
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/json',
          },
        },
        'user profile',
      );
      if (!res) {
        throw new BadRequestException('Could not reach Upstox. Check network/VPN and try again.');
      }
      const body = (await res.json()) as {
        status?: string;
        data?: { user_name?: string; user_id?: string };
      };
      if (!res.ok || body.status !== 'success') {
        throw new BadRequestException('Upstox token in .env was rejected. Check UPSTOX_ANALYTICS_TOKEN.');
      }
      return body.data?.user_name || body.data?.user_id || 'Upstox';
    } catch (error) {
      if (error instanceof BadRequestException) throw error;
      this.logger.warn(`Upstox profile check failed: ${String(error)}`);
      throw new BadRequestException('Could not verify Upstox token. Check UPSTOX_ANALYTICS_TOKEN and network.');
    }
  }
}