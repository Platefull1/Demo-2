import { redirect } from 'next/navigation';
import { stackServerApp } from '@/stack';
import { getOcorrenciasContext, isOcorrenciasOnlyUser } from '@/lib/ocorrencias-auth';
import NovaOcorrenciaClient from './NovaOcorrenciaClient';

export default async function NovaOcorrenciaPage({
  searchParams,
}: {
  searchParams: Promise<{ outroMes?: string }>;
}) {
  const ctx = await getOcorrenciasContext();
  const params = await searchParams;
  const outroMes = params.outroMes === '1';

  if (!ctx) {
    const user = await stackServerApp.getUser({ or: 'return-null' });
    // Já autenticado: não mandar ao login (loop com isolamento).
    if (user) redirect('/auth/continuar');
    redirect('/auth/login');
  }
  // Registro normal: precisa registrar. Outro mês: só quem tem ver_ocorrencias.
  if (outroMes) {
    if (!ctx.canView) redirect('/ocorrencias/nova');
  } else if (!ctx.canRegister) {
    if (ctx.canView) redirect('/ocorrencias');
    redirect('/auth/continuar');
  }

  const isOcorrenciasOnly = await isOcorrenciasOnlyUser();

  return (
    <NovaOcorrenciaClient
      isOcorrenciasOnly={isOcorrenciasOnly}
      canView={ctx.canView}
      outroMes={outroMes && ctx.canView}
    />
  );
}
