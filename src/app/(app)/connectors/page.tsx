import { asc, eq } from 'drizzle-orm';
import { requirePageAuth } from '@/server/auth/session';
import { getDb } from '@/server/db/client';
import { connectors } from '@/server/db/schema';
import { listConnectorProfiles } from '@/server/connectors/profile';
import { ConnectorCenter } from '@/components/connectors/connector-center';

export const dynamic = 'force-dynamic';
export const metadata = { title: '连接器' };

export default async function ConnectorsPage() {
  const auth = await requirePageAuth();
  const isAdmin = auth.role === 'owner' || auth.role === 'admin';
  const profiles = await listConnectorProfiles(auth.org.id);
  // 管理员的高级管理需要完整行（含传输方式 / 命令 / 地址）；普通用户不加载这些字段
  let adminRows: Parameters<typeof ConnectorCenter>[0]['adminRows'] = [];
  if (isAdmin) {
    const db = await getDb();
    const rows = await db.select().from(connectors).where(eq(connectors.orgId, auth.org.id)).orderBy(asc(connectors.createdAt));
    adminRows = rows.map((row) => ({
      id: row.id,
      name: row.name,
      description: row.description,
      transport: row.transport,
      command: row.command,
      args: row.args,
      url: row.url,
      enabled: row.enabled,
      status: row.status,
      lastError: row.lastError,
      lastCheckedAt: row.lastCheckedAt?.toISOString() || null,
      toolCount: row.toolCount,
      envKeys: Object.keys(row.envEnc || {}),
      headerKeys: Object.keys(row.headersEnc || {}),
    }));
  }
  return <ConnectorCenter profiles={profiles} isAdmin={isAdmin} allowStdio={process.env.MCP_ALLOW_STDIO !== 'false'} adminRows={adminRows} />;
}
