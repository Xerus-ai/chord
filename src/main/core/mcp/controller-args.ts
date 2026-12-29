import { z } from 'zod';

export const mcpArgSchemas = {
  loadAll: z.tuple([]),
  saveServer: z.tuple([
    z.strictObject({
      name: z.string(),
      transport: z.enum(['stdio', 'http']),
      command: z.string().optional(),
      args: z.array(z.string()).optional(),
      url: z.string().optional(),
      headers: z.record(z.string(), z.string()).optional(),
      env: z.record(z.string(), z.string()).optional(),
      providers: z.array(z.string()),
    }),
    z.array(z.string()).optional(),
  ]),
  removeServer: z.tuple([z.string()]),
  getProviders: z.tuple([]),
  refreshProviders: z.tuple([]),
};
