import { Prisma, PrismaClient } from '@prisma/client';

function prismaLogLevels(): Prisma.LogLevel[] {
  const levels: Prisma.LogLevel[] = ['error'];
  if (process.env.PRISMA_LOG_QUERY === '1' || process.env.PRISMA_LOG_QUERY === 'true') {
    levels.push('query');
  }
  return levels;
}

const prisma = new PrismaClient({ log: prismaLogLevels() });

export default prisma;
