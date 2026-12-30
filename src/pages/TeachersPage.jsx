import { useEffect, useState } from 'react';
import { SEO } from '../components/SEO';
import { AccountTab } from '../components/admin/tabs/AccountTab';
import { StatCard } from '../components/admin/ui/StatCard';
import { useAuth } from '../hooks/useAuth';
import { useToast } from '../hooks/useToast';
import { ROUTES } from '../constants/routes';
import { friendlyAdminError } from '../components/admin/utils/errors';
import {
  createTeacherProduct,
  fetchTeacherDashboard,
  setTeacherProductActive,
  uploadTeacherMaterialFile,
} from '../services/teacher-panel';

const EMPTY_FORM = { name: '', description: '', price: '', categoryId: '', downloadUrl: '' };

/**
 * Situação do material na loja. O material novo espera o administrador
 * publicar (M25/B6); depois de aprovado, a professora pausa e reativa.
 */
function productStatus(product) {
  if (product.active) return { label: 'Na loja', tone: 'bg-emerald-50 text-emerald-700' };
  if (product.approved === false) {
    return { label: 'Aguardando aprovação', tone: 'bg-amber-50 text-amber-700' };
  }
  return { label: 'Pausado', tone: 'bg-slate-100 text-slate-600' };
}

function currency(value) {
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(
    Number(value || 0),
  );
}

export function TeachersPage() {
  const { logoutAdmin } = useAuth();
  const { pushToast } = useToast();
  const [data, setData] = useState({ products: [], categories: [], summary: {} });
  const [form, setForm] = useState(EMPTY_FORM);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  // Arquivo do material: enviado ao Storage ANTES do cadastro (B6). O link
  // colado à mão nunca passava — o servidor só aceita arquivo da pasta dela.
  const [fileName, setFileName] = useState('');
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploading, setUploading] = useState(false);
  const [fileInputKey, setFileInputKey] = useState(0);

  async function load() {
    setLoading(true);
    try {
      setData(await fetchTeacherDashboard());
    } catch (error) {
      pushToast(friendlyAdminError(error, 'Não foi possível carregar seu painel.'), 'error');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function onLogout() {
    // B23: a rede pode cair no meio do "Sair". Sem aviso, ela ia embora do
    // computador compartilhado achando que tinha saído.
    try {
      await logoutAdmin();
    } catch (error) {
      pushToast(
        `Não foi possível sair: sua sessão continua ATIVA neste navegador. ${friendlyAdminError(
          error,
          'Tente de novo.',
        )}`,
        'error',
      );
    }
  }

  async function handleFile(event) {
    const file = event.target.files?.[0];
    if (!file) return;
    setUploading(true);
    setUploadProgress(0);
    setForm((current) => ({ ...current, downloadUrl: '' }));
    setFileName('');
    try {
      const downloadUrl = await uploadTeacherMaterialFile(file, setUploadProgress);
      setForm((current) => ({ ...current, downloadUrl }));
      setFileName(file.name);
    } catch (error) {
      setFileInputKey((n) => n + 1);
      pushToast(friendlyAdminError(error, 'Não foi possível enviar o arquivo.'), 'error');
    } finally {
      setUploading(false);
    }
  }

  async function createProduct(event) {
    event.preventDefault();
    if (!form.downloadUrl) {
      pushToast('Envie o arquivo do material antes de cadastrar.', 'error');
      return;
    }
    setSaving(true);
    try {
      await createTeacherProduct({
        ...form,
        price: Number(form.price),
        categoryId: form.categoryId || undefined,
      });
      setForm(EMPTY_FORM);
      setFileName('');
      setFileInputKey((n) => n + 1);
      pushToast(
        'Material enviado para aprovação. Ele aparece na loja assim que o administrador aprovar.',
        'success',
      );
      await load();
    } catch (error) {
      pushToast(friendlyAdminError(error, 'Não foi possível criar o produto.'), 'error');
    } finally {
      setSaving(false);
    }
  }

  async function toggleProduct(product) {
    try {
      await setTeacherProductActive(product.id, !product.active);
      await load();
    } catch (error) {
      pushToast(friendlyAdminError(error, 'Não foi possível atualizar o produto.'), 'error');
    }
  }

  const summary = data.summary || {};
  return (
    <main className="min-h-screen bg-slate-50 p-4 sm:p-8">
      <SEO title="Área do professor" pathname={ROUTES.professores} noindex />
      <div className="mx-auto max-w-6xl">
        <header className="mb-8 flex flex-wrap items-center justify-between gap-4">
          <div>
            <p className="text-sm font-semibold text-violet-700">Profª Marcia Cardoso</p>
            <h1 className="text-3xl font-bold text-slate-900">Área do professor</h1>
            <p className="mt-1 text-slate-600">Gerencie seus materiais e acompanhe suas vendas.</p>
          </div>
          <button
            type="button"
            onClick={onLogout}
            className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700"
          >
            Sair
          </button>
        </header>

        <section className="grid gap-4 sm:grid-cols-3">
          <StatCard
            label="Meus produtos"
            value={summary.products || 0}
            hint={`${summary.activeProducts || 0} visíveis na loja`}
            icon="box-seam-fill"
          />
          <StatCard label="Vendas" value={summary.sales || 0} icon="bag-check-fill" accent="info" />
          <StatCard
            label="Receita"
            value={currency(summary.revenue)}
            icon="cash-coin"
            accent="success"
          />
        </section>

        <section className="mt-8 grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
          <article className="rounded-2xl border border-slate-200 bg-white shadow-sm">
            <div className="border-b border-slate-100 p-5">
              <h2 className="font-bold text-slate-900">Meus produtos</h2>
            </div>
            {loading ? (
              <p className="p-5 text-sm text-slate-500">Carregando produtos...</p>
            ) : data.products.length === 0 ? (
              <p className="p-5 text-sm text-slate-500">Você ainda não cadastrou materiais.</p>
            ) : (
              <div className="divide-y divide-slate-100">
                {data.products.map((product) => {
                  const status = productStatus(product);
                  const pending = !product.active && product.approved === false;
                  return (
                    <div key={product.id} className="flex flex-wrap items-center gap-3 p-5">
                      <div className="min-w-0 flex-1">
                        <p className="font-semibold text-slate-900">{product.name}</p>
                        <p className="mt-1 text-sm text-slate-500">
                          {product.category || 'Sem categoria'} · {currency(product.price)} ·{' '}
                          {product.sales} vendas
                        </p>
                      </div>
                      <span
                        className={`rounded-full px-2.5 py-1 text-xs font-semibold ${status.tone}`}
                      >
                        {status.label}
                      </span>
                      <span className="text-sm font-semibold text-slate-700">
                        {currency(product.revenue)}
                      </span>
                      {pending ? null : (
                        <button
                          type="button"
                          onClick={() => toggleProduct(product)}
                          className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700"
                        >
                          {product.active ? 'Pausar' : 'Ativar'}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </article>

          <form
            onSubmit={createProduct}
            className="h-fit rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"
          >
            <h2 className="font-bold text-slate-900">Novo material</h2>
            <div className="mt-4 space-y-3">
              <input
                required
                value={form.name}
                onChange={(event) => setForm({ ...form, name: event.target.value })}
                placeholder="Nome do material"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
              <textarea
                value={form.description}
                onChange={(event) => setForm({ ...form, description: event.target.value })}
                placeholder="Descrição"
                rows="3"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
              <div className="rounded-lg border border-dashed border-slate-300 p-3 text-sm">
                <label
                  htmlFor="teacher-material-file"
                  className="block font-semibold text-slate-700"
                >
                  Arquivo do material (PDF, ZIP…)
                </label>
                <input
                  key={fileInputKey}
                  id="teacher-material-file"
                  type="file"
                  disabled={uploading || saving}
                  onChange={handleFile}
                  className="mt-2 block w-full text-sm"
                />
                <p className="mt-1 text-xs text-slate-500" aria-live="polite">
                  {uploading
                    ? `Enviando… ${uploadProgress}%`
                    : fileName
                      ? `Arquivo enviado: ${fileName}`
                      : 'É o que a cliente baixa depois de pagar. Até 50 MB.'}
                </p>
              </div>
              <input
                required
                min="0.01"
                step="0.01"
                type="number"
                value={form.price}
                onChange={(event) => setForm({ ...form, price: event.target.value })}
                placeholder="Preço"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
              <select
                value={form.categoryId}
                onChange={(event) => setForm({ ...form, categoryId: event.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              >
                <option value="">Sem categoria</option>
                {data.categories.map((category) => (
                  <option key={category.id} value={category.id}>
                    {category.name}
                  </option>
                ))}
              </select>
              <button
                type="submit"
                disabled={saving || uploading}
                className="w-full rounded-lg bg-violet-600 px-4 py-2.5 text-sm font-semibold text-white disabled:bg-violet-300"
              >
                {saving ? 'Salvando...' : 'Cadastrar material'}
              </button>
              <p className="text-xs text-slate-500">
                O material entra na loja depois que o administrador aprovar.
              </p>
            </div>
          </form>
        </section>

        <section className="mt-8">
          <h2 className="mb-4 text-xl font-bold text-slate-900">Minha conta</h2>
          <AccountTab />
        </section>
      </div>
    </main>
  );
}
