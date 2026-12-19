import path from 'node:path';

export interface AppConfig {
  port: number;
  databaseUrl: string | null;
  pgDataDir: string;
  gpsTableName: string | null;
  dynamodbEndpoint: string | null;
  awsRegion: string;
  localGpsStorePath: string;
  defaultLeaseMinutes: number;
  useMemoryStores: boolean;
  awsLocationApiKey: string | null;
  awsLocationMapStyle: string;
  awsLocationRoutesEnabled: boolean;
}

export function getConfig(): AppConfig {
  const cwd = process.cwd();
  const rootDataDir = path.resolve(cwd, cwd.endsWith('backend') ? '../.data' : '.data');
  return {
    port: Number(process.env.PORT || 4000),
    databaseUrl: process.env.DATABASE_URL?.trim() || null,
    pgDataDir: process.env.PG_DATA_DIR || path.join(rootDataDir, 'pgdata'),
    gpsTableName: process.env.GPS_TABLE_NAME?.trim() || null,
    dynamodbEndpoint: process.env.DYNAMODB_ENDPOINT?.trim() || null,
    awsRegion: process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION || 'ap-south-1',
    localGpsStorePath: process.env.LOCAL_GPS_STORE_PATH || path.join(rootDataDir, 'gps-store.json'),
    defaultLeaseMinutes: Number(process.env.DEFAULT_LEASE_MINUTES || 30),
    useMemoryStores: process.env.USE_MEMORY_STORES === '1',
    awsLocationApiKey: process.env.AWS_LOCATION_API_KEY?.trim() || null,
    awsLocationMapStyle: process.env.AWS_LOCATION_MAP_STYLE?.trim() || 'Standard',
    awsLocationRoutesEnabled:
      process.env.AWS_LOCATION_ROUTES_ENABLED === 'true' ||
      Boolean(process.env.AWS_LOCATION_API_KEY?.trim()),
  };
}
