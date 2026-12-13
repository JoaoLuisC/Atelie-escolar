import { useCallback, useEffect, useMemo, useState } from 'react';
import PropTypes from 'prop-types';
import { useToast } from '../../../hooks/useToast';
import {
  assignAdminProductSeller,
  fetchAdminDashboardData,
  fetchAdminUsers,
  fetchStoreOwner,
  patchAdminProduct,
  setStoreOwner,
  updateAdminUser,
} from '../../../services/admin-panel';
import { ERROR_CODES, isSessionError } from '../../../constants/error-codes';
import { formatPrice } from '../../../utils/currency';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { StatCard } from '../ui/StatCard';
import { friendlyAdminError } from '../utils/errors';

// Aba "Professores e clientes" do admin da plataforma: quem vende, quem
// compra, qual professora administra a loja (white label) e os produtos ainda
// sem dono. Era a página /admin/plataforma; virou aba do painel do admin.

const roleOf = (user) => String(user.role || '').toLowerCase();

export function PlatformTab({ onAuthExpired }) {
  const { pushToast } = useToast();
  const [dashboard, setDashboard] = useState({ summary: {}, products: [] });
  const [users, setUsers] = useState([]);
  const [storeOwnerId, setStoreOwnerId] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [updatingId, setUpdatingId] = useState('');

  // B24: sem conexão aparecia "Failed to fetch", e sessão vencida deixava o
  // painel aberto. Sessão → re-login (AdminPage); o resto, em português.
  const load = useCallback(
    () =>
      Promise.all([fetchAdminDashboardData(), fetchAdminUsers(), fetchStoreOwner()])
        .then(([dashboardData, usersData, owner]) => {
          setDashboard(dashboardData);
          setUsers(usersData.users || []);
          setStoreOwnerId(owner.sellerId || null);
          setLoadError('');
        })
        .catch((error) => {
          if (isSessionError(error)) {
            onAuthExpired?.();
            return;
          }
          setLoadError(
            friendlyAdminError(error, 'Não foi possível carregar professores e clientes.'),
          );
        })
        .finally(() => setLoading(false)),
    [onAuthExpired],
  );

  useEffect(() => {
    load();
  }, [load]);

  const teachers = useMemo(() => users.filter((user) => roleOf(user) === 'seller'), [users]);
  const teacherById = useMemo(
    () => new Map(teachers.map((teacher) => [teacher.id, teacher])),
    [teachers],
  );
  // Só CLIENTE: admin fora da lista, para "Tornar professor" nunca rebaixar
  // a conta da administração.
  const customers = useMemo(
    () => users.filter((user) => ['customer', ''].includes(roleOf(user))),
    [users],
  );
  const products = useMemo(() => dashboard.products || [], [dashboard.products]);
  const productsByTeacher = useMemo(() => {
    const byTeacher = new Map();
    for (const product of products) {
      if (!product.sellerId || !teacherById.has(product.sellerId)) continue;
      byTeacher.set(product.sellerId, [...(byTeacher.get(product.sellerId) || []), product]);
    }
    return byTeacher;
  }, [products, teacherById]);
  // M24: órfão é o produto sem professora ATIVA — sem dono ou com dono que
  // perdeu o acesso. Antes só o `sellerId` nulo contava, e o produto de quem
  // saiu continuava à venda sem aparecer em tela nenhuma.
  const orphanProducts = products.filter(
    (product) => !product.sellerId || !teacherById.has(product.sellerId),
  );
  // B6: material enviado pela área do professor nasce fora da loja e espera
  // o admin publicar. Produto da dona da loja é dela (rascunho), não entra.
  const pendingProducts = products.filter(
    (product) =>
      teacherById.has(product.sellerId) &&
      product.sellerId !== storeOwnerId &&
      !product.active &&
      !product.approvedAt,
  );

  const teacherName = (id) => {
    const teacher = teacherById.get(id);
    return teacher ? teacher.name || teacher.email : '';
  };

  async function run(id, action, success) {
    setUpdatingId(id);
    try {
      await action();
      pushToast(success, 'success');
      await load();
    } catch (error) {
      if (isSessionError(error)) {
        onAuthExpired?.();
        return;
      }
      if (error?.code === ERROR_CODES.CONFLICT) {
        // M24: o servidor recusa (409) o que deixaria produto à venda sem
        // dona — a mensagem diz o que fazer; a lista é relida para mostrar o
        // estado real.
        pushToast(
          friendlyAdminError(
            error,
            'Não foi possível concluir: esta professora ainda tem produtos. Transfira os produtos antes.',
          ),
          'warning',
        );
        await load();
        return;
      }
      pushToast(friendlyAdminError(error, 'Não foi possível salvar.'), 'error');
    } finally {
      setUpdatingId('');
    }
  }

  function removeAccess(teacher) {
    const own = productsByTeacher.get(teacher.id) || [];
    if (own.length > 0) {
      // M24: remover o acesso deixava os produtos dela à venda, sem dono em
      // tela nenhuma. Primeiro os produtos mudam de mãos.
      pushToast(
        `${teacher.name || teacher.email} ainda tem ${own.length} ${
          own.length === 1 ? 'produto' : 'produtos'
        }. Use "Transferir produtos para…" ao lado do nome dela e depois remova o acesso.`,
        'warning',
      );
      return;
    }
    run(
      teacher.id,
      () => updateAdminUser({ id: teacher.id, role: 'customer' }),
      'Acesso de professor removido.',
    );
  }

  function transferProducts(teacher, targetId) {
    const own = productsByTeacher.get(teacher.id) || [];
    run(
      teacher.id,
      async () => {
        for (const product of own) {
          await assignAdminProductSeller(product.id, targetId);
        }
      },
      `Produtos transferidos para ${teacherName(targetId)}.`,
    );
  }

  const summary = dashboard.summary || {};
  return (
    <div className="space-y-6">
      {loadError ? (
        <div
          role="alert"
          className="flex flex-col items-start gap-3 rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700"
        >
          <p>{loadError}</p>
          <Button variant="secondary" size="sm" icon="arrow-clockwise" onClick={() => load()}>
            Tentar de novo
          </Button>
        </div>
      ) : null}

      <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Professores" value={teachers.length} icon="mortarboard-fill" />
        <StatCard label="Clientes" value={customers.length} icon="people-fill" accent="info" />
        <StatCard
          label="Faturamento total"
          value={formatPrice(summary.revenueTotal || 0)}
          icon="bank2"
          accent="success"
        />
        <StatCard
          label="Faturamento no mês"
          value={formatPrice(summary.revenueMonth || 0)}
          icon="cash-coin"
          accent="success"
        />
      </section>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card
          title="Professores"
          subtitle="Quem vende na plataforma. A dona da loja administra produtos, pedidos e a página da loja."
        >
          {loading ? (
            <p className="text-sm text-slate-500">Carregando…</p>
          ) : teachers.length === 0 ? (
            <p className="text-sm text-slate-500">Nenhum professor cadastrado.</p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {teachers.map((teacher) => {
                const owner = teacher.id === storeOwnerId;
                const own = productsByTeacher.get(teacher.id) || [];
                const others = teachers.filter((other) => other.id !== teacher.id);
                return (
                  <li key={teacher.id} className="flex flex-wrap items-center gap-3 py-3">
                    <div className="min-w-0 flex-1">
                      <p className="flex items-center gap-2 truncate font-semibold text-slate-900">
                        {teacher.name || teacher.email}
                        {owner ? (
                          <span className="rounded-full bg-violet-100 px-2 py-0.5 text-[11px] font-bold text-violet-700">
                            Dona da loja
                          </span>
                        ) : null}
                      </p>
                      <p className="truncate text-sm text-slate-500">
                        {teacher.email} · {own.length} produtos
                      </p>
                    </div>
                    {own.length > 0 && others.length > 0 ? (
                      <select
                        value=""
                        aria-label={`Transferir produtos de ${teacher.name || teacher.email}`}
                        disabled={updatingId === teacher.id}
                        onChange={(event) =>
                          event.target.value && transferProducts(teacher, event.target.value)
                        }
                        className="rounded-lg border border-slate-300 px-2 py-2 text-xs"
                      >
                        <option value="">Transferir produtos para…</option>
                        {others.map((other) => (
                          <option key={other.id} value={other.id}>
                            {other.name || other.email}
                          </option>
                        ))}
                      </select>
                    ) : null}
                    {owner ? null : (
                      <button
                        type="button"
                        disabled={updatingId === teacher.id}
                        onClick={() =>
                          run(
                            teacher.id,
                            () => setStoreOwner(teacher.id),
                            'Dona da loja definida. Ela e a dona anterior precisam entrar de novo no painel.',
                          )
                        }
                        className="rounded-lg border border-violet-200 px-3 py-2 text-xs font-semibold text-violet-700 disabled:opacity-50"
                      >
                        Tornar dona da loja
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={updatingId === teacher.id || owner}
                      title={owner ? 'Defina outra dona da loja antes de remover.' : undefined}
                      onClick={() => removeAccess(teacher)}
                      className="rounded-lg border border-rose-200 px-3 py-2 text-xs font-semibold text-rose-700 disabled:opacity-50"
                    >
                      Remover acesso
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>

        <Card title="Clientes" subtitle="Promova uma conta de cliente para professor(a).">
          {loading ? (
            <p className="text-sm text-slate-500">Carregando…</p>
          ) : customers.length === 0 ? (
            <p className="text-sm text-slate-500">Nenhum cliente cadastrado.</p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {customers.slice(0, 12).map((customer) => (
                <li key={customer.id} className="flex items-center gap-3 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-semibold text-slate-900">
                      {customer.name || customer.email}
                    </p>
                    <p className="truncate text-sm text-slate-500">{customer.email}</p>
                  </div>
                  <button
                    type="button"
                    disabled={updatingId === customer.id}
                    onClick={() =>
                      run(
                        customer.id,
                        () => updateAdminUser({ id: customer.id, role: 'seller' }),
                        'Conta promovida a professor(a).',
                      )
                    }
                    className="rounded-lg border border-violet-200 px-3 py-2 text-xs font-semibold text-violet-700 disabled:opacity-50"
                  >
                    Tornar professor(a)
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <Card
        title="Materiais aguardando aprovação"
        subtitle="O material enviado pela área do professor só entra na loja quando você publica."
      >
        {loading ? (
          <p className="text-sm text-slate-500">Carregando…</p>
        ) : pendingProducts.length === 0 ? (
          <p className="text-sm text-slate-500">Nenhum material esperando aprovação.</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {pendingProducts.map((product) => (
              <li key={product.id} className="flex flex-wrap items-center gap-3 py-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-semibold text-slate-900">{product.name}</p>
                  <p className="truncate text-sm text-slate-500">
                    {teacherName(product.sellerId)} · {formatPrice(product.price || 0)}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={updatingId === product.id}
                  onClick={() =>
                    run(
                      product.id,
                      () => patchAdminProduct({ id: product.id, active: true }),
                      'Material publicado na loja.',
                    )
                  }
                  className="rounded-lg border border-emerald-200 px-3 py-2 text-xs font-semibold text-emerald-700 disabled:opacity-50"
                >
                  Publicar na loja
                </button>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card
        title="Produtos sem professor"
        subtitle="Produtos sem dono ou de quem perdeu o acesso. Atribua cada um a um(a) professor(a) para ele aparecer na área dele(a)."
      >
        {loading ? (
          <p className="text-sm text-slate-500">Carregando…</p>
        ) : orphanProducts.length === 0 ? (
          <p className="text-sm text-slate-500">Todos os produtos já têm professor responsável.</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {orphanProducts.map((product) => (
              <li key={product.id} className="flex flex-wrap items-center gap-3 py-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-semibold text-slate-900">{product.name}</p>
                  {product.sellerId ? (
                    <p className="text-xs text-amber-700">
                      De uma professora que não tem mais acesso
                      {product.active ? ' · ainda à venda' : ''}
                    </p>
                  ) : null}
                </div>
                <select
                  defaultValue=""
                  aria-label={`Professor(a) de ${product.name}`}
                  disabled={updatingId === product.id}
                  onChange={(event) =>
                    event.target.value &&
                    run(
                      product.id,
                      () => assignAdminProductSeller(product.id, event.target.value),
                      'Produto atribuído.',
                    )
                  }
                  className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                >
                  <option value="">Atribuir professor(a)…</option>
                  {teachers.map((teacher) => (
                    <option key={teacher.id} value={teacher.id}>
                      {teacher.name || teacher.email}
                    </option>
                  ))}
                </select>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

PlatformTab.propTypes = {
  /** Sessão vencida: o AdminPage volta para o login. */
  onAuthExpired: PropTypes.func,
};
