import PropTypes from 'prop-types';
import { useEffect, useRef, useState } from 'react';
import { ModalWizard } from './ModalWizard';
import { useToast } from '../hooks/useToast';
import { requestAiAssist, uploadProductAsset } from '../services/admin-panel';
import { AiAssistPanel } from './admin/ui/AiAssistPanel';
import { formatPrice } from '../utils/currency';
import { categoryLabel } from './admin/utils/category-label';
import {
  cleanBenefits,
  cleanFaq,
  cleanReviews,
  deriveDisplayName,
  normalizeBenefits,
  normalizeFaq,
  normalizeReviews,
  validateProductStep,
} from './product-wizard-form';

const EMPTY_PRODUCT_FORM = {
  id: '',
  name: '',
  category: '',
  description: '',
  downloadUrl: '',
  price: '',
  originalPrice: '',
  productType: 'individual',
  featured: false,
  // Categorias além da principal (um produto pode estar em várias).
  extraCategoryIds: [],
  // Formatos mostrados no card da loja.
  formats: ['pdf', 'imprimivel'],
};

const FORMAT_OPTIONS = [
  { value: 'pdf', label: 'PDF' },
  { value: 'imprimivel', label: 'Imprimível' },
  { value: 'canva', label: 'Canva (editável)' },
];

export function ProductWizard({
  isOpen,
  onClose,
  onSubmit,
  categories = [],
  initialProduct = null,
}) {
  const { pushToast } = useToast();
  const [currentStep, setCurrentStep] = useState(0);
  const [images, setImages] = useState([]);
  const [videos, setVideos] = useState([]);
  const [benefits, setBenefits] = useState([]);
  const [faq, setFaq] = useState([]);
  const [reviews, setReviews] = useState([]);
  const [formData, setFormData] = useState({ ...EMPTY_PRODUCT_FORM });
  const [submitting, setSubmitting] = useState(false);

  // Declarado ANTES do efeito que o chama: o React Compiler acusa
  // `react-hooks/immutability` quando um valor é acessado acima da própria
  // declaração, e a ordem antiga só funcionava porque efeito roda depois do
  // render. Mover é reordenação pura — nada muda em runtime.
  const resetForm = () => {
    setFormData({ ...EMPTY_PRODUCT_FORM });
    setImages(['']);
    setVideos([]);
    setBenefits([]);
    setFaq([]);
    setReviews([]);
    setCurrentStep(0);
  };

  useEffect(() => {
    if (initialProduct) {
      const initialCategoryId = String(
        initialProduct.categoryId ??
          initialProduct.category_id ??
          categories.find((cat) => cat.name === initialProduct.category)?.id ??
          '',
      );
      setFormData({
        id: initialProduct.id || '',
        name: initialProduct.name || '',
        category: initialCategoryId,
        description: initialProduct.description || '',
        downloadUrl: initialProduct.downloadUrl || '',
        price: initialProduct.price || '',
        originalPrice: initialProduct.originalPrice || '',
        // `is_kit` sozinho também indica kit: um produto gravado só com a
        // flag abria como "individual" e a edição o rebaixava (ADM-23).
        productType: initialProduct.productType || (initialProduct.isKit ? 'kit' : 'individual'),
        featured: initialProduct.featured === true,
        extraCategoryIds: (initialProduct.categoryIds || [])
          .map(String)
          .filter((id) => id && id !== initialCategoryId),
        formats: Array.isArray(initialProduct.formats)
          ? initialProduct.formats
          : [...EMPTY_PRODUCT_FORM.formats],
      });
      setImages(
        initialProduct.images && initialProduct.images.length > 0
          ? initialProduct.images
          : initialProduct.image
            ? [initialProduct.image]
            : [''],
      );
      setVideos(initialProduct.videos || []);
      setBenefits(normalizeBenefits(initialProduct.benefits));
      setFaq(normalizeFaq(initialProduct.faq));
      setReviews(normalizeReviews(initialProduct.reviews));
      setCurrentStep(0);
    } else {
      resetForm();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialProduct, isOpen]);

  const handleInputChange = (e) => {
    const { name, value, type, checked } = e.target;
    setFormData((prev) => ({
      ...prev,
      [name]: type === 'checkbox' ? checked : value,
    }));
  };

  // Marca/desmarca um item de uma lista do formulário (categorias extras,
  // formatos).
  const toggleInList = (field, value) => {
    setFormData((prev) => {
      const list = prev[field] || [];
      return {
        ...prev,
        [field]: list.includes(value) ? list.filter((item) => item !== value) : [...list, value],
      };
    });
  };

  const handleAddImage = () => {
    setImages([...images, '']);
  };

  const handleRemoveImage = (index) => {
    setImages(images.filter((_, i) => i !== index));
  };

  const handleImageChange = (index, value) => {
    const newImages = [...images];
    newImages[index] = value;
    setImages(newImages);
  };

  const handleAddVideo = () => {
    setVideos([...videos, '']);
  };

  const handleRemoveVideo = (index) => {
    setVideos(videos.filter((_, i) => i !== index));
  };

  const handleVideoChange = (index, value) => {
    const newVideos = [...videos];
    newVideos[index] = value;
    setVideos(newVideos);
  };

  // A REGRA mora em product-wizard-form.js; aqui fica só como avisar.
  // Separar as duas foi o que tornou a validação testável: ela decide se um
  // produto pode ser salvo, e vivia dentro de um componente que nenhuma
  // suíte monta.
  const validateStep = (step) => {
    const erro = validateProductStep(step, formData, images);
    if (erro) {
      pushToast(erro, 'error');
      return false;
    }
    return true;
  };

  const handleStepChange = (newStep) => {
    if (newStep > currentStep && !validateStep(currentStep)) {
      return;
    }
    setCurrentStep(newStep);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (submitting) return;

    // Ao salvar, valida os campos obrigatórios de TODOS os steps (não só o
    // atual). Se algum falhar, leva ao primeiro step incompleto e bloqueia o
    // save — evita persistir produto incompleto a partir de qualquer step.
    const REQUIRED_STEPS = [0, 1, 2];
    for (const step of REQUIRED_STEPS) {
      if (!validateStep(step)) {
        setCurrentStep(step);
        return;
      }
    }

    const validImages = images.filter((img) => img.trim());
    const validVideos = videos.filter((vid) => vid.trim());

    const completeProduct = {
      ...formData,
      // A principal primeiro; as outras marcadas vêm depois, sem repetir.
      categoryIds: [
        formData.category,
        ...formData.extraCategoryIds.filter((id) => id !== formData.category),
      ].filter(Boolean),
      images: validImages,
      videos: validVideos,
      benefits: cleanBenefits(benefits),
      faq: cleanFaq(faq),
      reviews: cleanReviews(reviews),
    };

    // Espera a resposta e NÃO fecha sozinho (ADM-27): quem fecha é o pai, só
    // no sucesso. Com 4 passos e uploads, fechar antes da resposta perdia o
    // formulário inteiro numa falha de salvamento.
    setSubmitting(true);
    try {
      await onSubmit(completeProduct);
    } finally {
      setSubmitting(false);
    }
  };

  if (!isOpen) return null;

  const steps = [
    { id: 'basic', label: 'Nome e descrição' },
    { id: 'media', label: 'Fotos, vídeo e arquivo' },
    // "Preço e tipo", e não "Preço & Variações": o passo não tem variação
    // nenhuma, só preço, preço original e tipo (ADM-30).
    { id: 'pricing', label: 'Preço e tipo' },
    { id: 'conversion', label: 'Benefícios, perguntas e depoimentos' },
  ];

  // O que a IA recebe: só o que já está digitado no formulário.
  function aiInput() {
    return {
      name: formData.name,
      category: categories.find((cat) => cat.id === formData.category)?.name || '',
      description: formData.description,
      price: formData.price,
    };
  }

  // Benefícios e FAQ sugeridos entram DEPOIS dos que já existem (nada é apagado).
  function applyAiExtras(suggestion) {
    setBenefits((prev) => [
      ...prev.filter((item) => item.label),
      ...suggestion.beneficios.map((label) => ({ icon: '', label })),
    ]);
    setFaq((prev) => [
      ...prev.filter((item) => item.question || item.answer),
      ...suggestion.faq.map((item) => ({ question: item.pergunta, answer: item.resposta })),
    ]);
    pushToast('Benefícios e perguntas adicionados na etapa Conversão.', 'success');
  }

  return (
    <ModalWizard
      title={initialProduct ? 'Editar Produto' : 'Adicionar Produto'}
      steps={steps}
      currentStep={currentStep}
      onStepChange={handleStepChange}
      onClose={onClose}
      onSubmit={handleSubmit}
      submitLabel="Salvar Produto"
      size="modal-large"
      submitting={submitting}
    >
      {currentStep === 0 ? (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field className="sm:col-span-2" label="Nome do produto *" htmlFor="product-name">
            <input
              id="product-name"
              type="text"
              name="name"
              value={formData.name}
              onChange={handleInputChange}
              placeholder="Ex: Kit Festa Junina Completo (é o título do card e da página do produto)"
              className={INPUT_CLASS}
            />
          </Field>

          <Field
            label="Categoria principal *"
            htmlFor="product-category"
            hint="É a que aparece na etiqueta do produto."
          >
            <select
              id="product-category"
              name="category"
              value={formData.category}
              onChange={handleInputChange}
              className={INPUT_CLASS}
            >
              <option value="">Selecione uma categoria…</option>
              {categories.map((cat) => (
                <option key={cat.id} value={cat.id}>
                  {categoryLabel(cat.name)}
                </option>
              ))}
            </select>
          </Field>

          {/* Destaque editável aqui (ADM-28): antes o wizard sempre mandava
              `featured: false` e editar um produto em destaque o tirava dele. */}
          <label
            htmlFor="product-featured"
            className="flex cursor-pointer items-start gap-3 self-end rounded-xl border border-slate-200 bg-slate-50/60 p-3"
          >
            <input
              id="product-featured"
              type="checkbox"
              name="featured"
              checked={formData.featured}
              onChange={handleInputChange}
              className="mt-1 h-4 w-4 rounded border-slate-300 text-brand-600 focus:ring-brand-500"
            />
            <span>
              <span className="block text-sm font-semibold text-slate-800">★ Destaque</span>
              <span className="block text-xs text-slate-500">
                Produtos em destaque ganham o selo na loja.
              </span>
            </span>
          </label>

          {categories.length > 1 ? (
            <fieldset className="sm:col-span-2">
              <legend className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500">
                Outras categorias
              </legend>
              <p className="mb-2 text-xs text-slate-500">
                O produto também aparece nas categorias marcadas aqui. Pode marcar quantas quiser.
              </p>
              <div className="flex flex-wrap gap-2">
                {categories
                  .filter((cat) => cat.id !== formData.category)
                  .map((cat) => (
                    <label
                      key={cat.id}
                      className="inline-flex min-h-[40px] cursor-pointer items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-700 has-[:checked]:border-brand-300 has-[:checked]:bg-brand-50 has-[:checked]:text-brand-800"
                    >
                      <input
                        type="checkbox"
                        checked={formData.extraCategoryIds.includes(cat.id)}
                        onChange={() => toggleInList('extraCategoryIds', cat.id)}
                        className="h-4 w-4 rounded border-slate-300 text-brand-600 focus:ring-brand-500"
                      />
                      {categoryLabel(cat.name)}
                    </label>
                  ))}
              </div>
            </fieldset>
          ) : null}

          <Field className="sm:col-span-2" label="Descrição *" htmlFor="product-description">
            <textarea
              id="product-description"
              name="description"
              value={formData.description}
              onChange={handleInputChange}
              rows="5"
              placeholder="O texto principal da página do produto: para que serve, o que vem no arquivo (quantas páginas, formato), para qual série ou ocasião e como usar em sala."
              className={INPUT_CLASS}
            />
          </Field>

          <div className="flex flex-col gap-3 sm:col-span-2">
            <AiAssistPanel
              title="Escrever descrição com IA"
              description="A IA escreve uma descrição de venda, benefícios e perguntas frequentes a partir do nome, da categoria e do que você já escreveu. Você revisa e escolhe o que usar."
              buttonLabel="Escrever descrição"
              onRequest={() => requestAiAssist('productCopy', aiInput())}
              renderSuggestion={(suggestion) => (
                <>
                  <p className="whitespace-pre-line">{suggestion.descricao}</p>
                  <button
                    type="button"
                    onClick={() =>
                      setFormData((prev) => ({ ...prev, description: suggestion.descricao }))
                    }
                    className={AI_USE_BUTTON}
                  >
                    Usar esta descrição
                  </button>
                  {suggestion.beneficios.length || suggestion.faq.length ? (
                    <div className="space-y-2 border-t border-slate-100 pt-3">
                      {suggestion.beneficios.length ? (
                        <p>
                          <strong>Benefícios:</strong> {suggestion.beneficios.join(' · ')}
                        </p>
                      ) : null}
                      {suggestion.faq.map((item) => (
                        <p key={item.pergunta}>
                          <strong>{item.pergunta}</strong> {item.resposta}
                        </p>
                      ))}
                      <button
                        type="button"
                        onClick={() => applyAiExtras(suggestion)}
                        className={AI_USE_BUTTON}
                      >
                        Usar benefícios e perguntas (aba Conversão)
                      </button>
                    </div>
                  ) : null}
                </>
              )}
            />
            <AiAssistPanel
              title="Sugerir nome, Google e preço"
              description="Sugere um nome mais fácil de achar, como o material aparece no Google e uma faixa de preço comparando com os outros materiais da loja."
              buttonLabel="Sugerir"
              onRequest={() => requestAiAssist('productSeo', aiInput())}
              renderSuggestion={(suggestion) => (
                <>
                  <p>
                    <strong>Nome:</strong> {suggestion.nome}
                  </p>
                  <button
                    type="button"
                    onClick={() => setFormData((prev) => ({ ...prev, name: suggestion.nome }))}
                    className={AI_USE_BUTTON}
                  >
                    Usar este nome
                  </button>
                  <div className="rounded-lg bg-slate-50 p-3 text-xs">
                    <p className="text-[13px] font-semibold text-blue-800">
                      {suggestion.tituloGoogle}
                    </p>
                    <p className="mt-1 text-slate-600">{suggestion.descricaoGoogle}</p>
                    <p className="mt-2 text-slate-500">
                      Assim o material pode aparecer no Google. O Google usa o nome e o começo da
                      descrição.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setFormData((prev) => ({
                        ...prev,
                        description: `${suggestion.descricaoGoogle}

${prev.description}`.trim(),
                      }))
                    }
                    className={AI_USE_BUTTON}
                  >
                    Pôr o resumo no início da descrição
                  </button>
                  {suggestion.precoMaximo > 0 ? (
                    <div className="border-t border-slate-100 pt-3">
                      <p>
                        <strong>Preço sugerido:</strong> {formatPrice(suggestion.precoMinimo)} a{' '}
                        {formatPrice(suggestion.precoMaximo)}
                      </p>
                      {suggestion.justificativaPreco ? (
                        <p className="text-xs text-slate-500">{suggestion.justificativaPreco}</p>
                      ) : null}
                      <button
                        type="button"
                        onClick={() =>
                          setFormData((prev) => ({
                            ...prev,
                            price: (
                              Math.round(
                                ((suggestion.precoMinimo + suggestion.precoMaximo) / 2) * 100,
                              ) / 100
                            ).toFixed(2),
                          }))
                        }
                        className={AI_USE_BUTTON}
                      >
                        Usar o meio da faixa no preço
                      </button>
                    </div>
                  ) : null}
                </>
              )}
            />
          </div>
        </div>
      ) : null}

      {currentStep === 1 ? (
        <div className="flex flex-col gap-5">
          <Field
            label="Imagens do produto *"
            htmlFor="product-images"
            hint="Recomendado: 1200 × 1200 px (quadrada), que preenche os cards da página inicial e a página do produto sem cortes. Foto 4:3? Use 1200 × 900 px: ela aparece inteira, com faixas nas laterais. JPG, PNG ou WebP até 500 kB."
          >
            <div id="product-images" className="flex flex-col gap-3">
              {images.map((image, idx) => (
                <AssetUploader
                  key={`image-${idx}`}
                  kind="image"
                  accept="image/jpeg,image/png,image/webp,image/avif,image/gif"
                  label={`Imagem ${idx + 1}`}
                  value={image}
                  onChange={(v) => handleImageChange(idx, v)}
                  onRemove={images.length > 1 ? () => handleRemoveImage(idx) : null}
                  pushToast={pushToast}
                />
              ))}
            </div>
            <button
              type="button"
              onClick={handleAddImage}
              className={`${SECONDARY_BTN_CLASS} mt-2`}
            >
              <i className="bi bi-plus-lg" /> Adicionar imagem
            </button>
          </Field>

          <Field
            label="Vídeos (opcional)"
            htmlFor="product-videos"
            hint="MP4, WebM ou MOV de até 50 MB (limite do armazenamento). Vídeo maior? Publique no YouTube e cole o link: a página do produto mostra o player."
          >
            <div id="product-videos" className="flex flex-col gap-3">
              {videos.map((video, idx) => (
                <AssetUploader
                  key={`video-${idx}`}
                  kind="video"
                  accept="video/mp4,video/webm,video/quicktime"
                  label={`Vídeo ${idx + 1}`}
                  value={video}
                  onChange={(v) => handleVideoChange(idx, v)}
                  onRemove={() => handleRemoveVideo(idx)}
                  pushToast={pushToast}
                />
              ))}
            </div>
            <button
              type="button"
              onClick={handleAddVideo}
              className={`${SECONDARY_BTN_CLASS} mt-2`}
            >
              <i className="bi bi-plus-lg" /> Adicionar vídeo
            </button>
          </Field>

          <Field
            label="Arquivo para download *"
            htmlFor="product-download"
            hint="O que a cliente baixa depois de pagar: PDF, ZIP ou similar até 50 MB. Fica guardado em pasta privada e só sai por link de uso único, nunca aparece na loja."
          >
            <AssetUploader
              kind="download"
              accept="application/pdf,application/zip,application/x-zip-compressed,application/octet-stream"
              label="Arquivo do produto"
              value={formData.downloadUrl}
              onChange={(v) => setFormData((prev) => ({ ...prev, downloadUrl: v }))}
              pushToast={pushToast}
            />
          </Field>
        </div>
      ) : null}

      {currentStep === 2 ? (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Preço (R$) *" htmlFor="product-price">
            <input
              id="product-price"
              type="number"
              name="price"
              value={formData.price}
              onChange={handleInputChange}
              step="0.01"
              min="0"
              placeholder="Ex: 39.90"
              className={INPUT_CLASS}
            />
          </Field>

          <Field
            label="Preço original (opcional)"
            htmlFor="product-original-price"
            hint='Preço "de" riscado ao lado do preço atual, para mostrar o desconto. Só aparece se for maior que o preço.'
          >
            <input
              id="product-original-price"
              type="number"
              name="originalPrice"
              value={formData.originalPrice}
              onChange={handleInputChange}
              step="0.01"
              min="0"
              placeholder="Ex: 65.00"
              className={INPUT_CLASS}
            />
          </Field>

          <Field
            className="sm:col-span-2"
            label="Tipo de produto"
            htmlFor="product-type"
            hint="Produto individual é um material só. Kit é um pacote com vários materiais: a página mostra a lista do que vem dentro."
          >
            <select
              id="product-type"
              name="productType"
              value={formData.productType}
              onChange={handleInputChange}
              className={INPUT_CLASS}
            >
              <option value="individual">Produto individual</option>
              <option value="kit">Kit</option>
            </select>
          </Field>

          <fieldset className="sm:col-span-2">
            <legend className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500">
              Formatos mostrados no card
            </legend>
            <p className="mb-2 text-xs text-slate-500">
              Aparecem no card do produto na loja, acima do preço. Marque só o que o arquivo
              realmente entrega.
            </p>
            <div className="flex flex-wrap gap-2">
              {FORMAT_OPTIONS.map((option) => (
                <label
                  key={option.value}
                  className="inline-flex min-h-[40px] cursor-pointer items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-700 has-[:checked]:border-brand-300 has-[:checked]:bg-brand-50 has-[:checked]:text-brand-800"
                >
                  <input
                    type="checkbox"
                    checked={formData.formats.includes(option.value)}
                    onChange={() => toggleInList('formats', option.value)}
                    className="h-4 w-4 rounded border-slate-300 text-brand-600 focus:ring-brand-500"
                  />
                  {option.label}
                </label>
              ))}
            </div>
          </fieldset>
        </div>
      ) : null}

      {currentStep === 3 ? (
        <div className="flex flex-col gap-6">
          <BenefitsEditor value={benefits} onChange={setBenefits} />
          <FaqEditor value={faq} onChange={setFaq} />
          <ReviewsEditor value={reviews} onChange={setReviews} />
        </div>
      ) : null}
    </ModalWizard>
  );
}

const AI_USE_BUTTON =
  'inline-flex w-fit items-center gap-1.5 rounded-lg border border-violet-200 bg-white px-3 py-1.5 text-xs font-semibold text-violet-700 transition hover:bg-violet-50';
const INPUT_CLASS =
  'w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-100';
const SECONDARY_BTN_CLASS =
  'inline-flex w-fit items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-50';
const IMAGE_MAX_BYTES = 500 * 1024; // §3.2 guard rail: 500kB por imagem

const EDITOR_PROP_TYPES = {
  value: PropTypes.array.isRequired,
  onChange: PropTypes.func.isRequired,
};

function RemoveRowButton({ onClick, label }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-500 transition hover:bg-rose-50 hover:text-rose-700"
    >
      <i className="bi bi-trash" />
    </button>
  );
}

RemoveRowButton.propTypes = {
  onClick: PropTypes.func.isRequired,
  label: PropTypes.string.isRequired,
};

function BenefitsEditor({ value, onChange }) {
  const update = (index, patch) =>
    onChange(value.map((item, i) => (i === index ? { ...item, ...patch } : item)));
  const add = () => onChange([...value, { icon: '', label: '' }]);
  const remove = (index) => onChange(value.filter((_, i) => i !== index));

  return (
    <Field
      label="Benefícios"
      htmlFor="product-benefits"
      hint="Frases curtas com ícone, logo abaixo do preço na página do produto (ex.: Pronto para imprimir). Ícone opcional (ex.: printer-fill, file-pdf-fill). Vazio = a loja mostra 4 benefícios padrão."
    >
      <div id="product-benefits" className="flex flex-col gap-2">
        {value.map((item, idx) => (
          <div key={`benefit-${idx}`} className="flex flex-col gap-2 sm:flex-row sm:items-start">
            <input
              type="text"
              value={item.icon}
              onChange={(e) => update(idx, { icon: e.target.value })}
              placeholder="ícone (opcional)"
              aria-label={`Ícone do benefício ${idx + 1}`}
              className={`${INPUT_CLASS} sm:w-44`}
            />
            <div className="flex flex-1 items-start gap-2">
              <input
                type="text"
                value={item.label}
                onChange={(e) => update(idx, { label: e.target.value })}
                placeholder="Ex: PDF em alta resolução"
                aria-label={`Texto do benefício ${idx + 1}`}
                className={INPUT_CLASS}
              />
              <RemoveRowButton onClick={() => remove(idx)} label={`Remover benefício ${idx + 1}`} />
            </div>
          </div>
        ))}
      </div>
      <button type="button" onClick={add} className={`${SECONDARY_BTN_CLASS} mt-2`}>
        <i className="bi bi-plus-lg" /> Adicionar benefício
      </button>
    </Field>
  );
}

BenefitsEditor.propTypes = EDITOR_PROP_TYPES;

function FaqEditor({ value, onChange }) {
  const update = (index, patch) =>
    onChange(value.map((item, i) => (i === index ? { ...item, ...patch } : item)));
  const add = () => onChange([...value, { question: '', answer: '' }]);
  const remove = (index) => onChange(value.filter((_, i) => i !== index));

  return (
    <Field
      label="Perguntas frequentes (FAQ)"
      htmlFor="product-faq"
      hint="Perguntas que a cliente faria antes de comprar, com a resposta; abrem e fecham na página do produto. Linhas vazias são descartadas."
    >
      <div id="product-faq" className="flex flex-col gap-3">
        {value.map((item, idx) => (
          <div key={`faq-${idx}`} className="rounded-lg border border-slate-200 bg-slate-50/60 p-3">
            <div className="flex items-start gap-2">
              <input
                type="text"
                value={item.question}
                onChange={(e) => update(idx, { question: e.target.value })}
                placeholder="Pergunta"
                aria-label={`Pergunta ${idx + 1}`}
                className={INPUT_CLASS}
              />
              <RemoveRowButton onClick={() => remove(idx)} label={`Remover pergunta ${idx + 1}`} />
            </div>
            <textarea
              value={item.answer}
              onChange={(e) => update(idx, { answer: e.target.value })}
              placeholder="Resposta"
              rows="2"
              aria-label={`Resposta ${idx + 1}`}
              className={`${INPUT_CLASS} mt-2`}
            />
          </div>
        ))}
      </div>
      <button type="button" onClick={add} className={`${SECONDARY_BTN_CLASS} mt-2`}>
        <i className="bi bi-plus-lg" /> Adicionar pergunta
      </button>
    </Field>
  );
}

FaqEditor.propTypes = EDITOR_PROP_TYPES;

function ReviewsEditor({ value, onChange }) {
  const update = (index, patch) =>
    onChange(value.map((item, i) => (i === index ? { ...item, ...patch } : item)));
  const add = () =>
    onChange([...value, { author: '', role: '', location: '', text: '', rating: '' }]);
  const remove = (index) => onChange(value.filter((_, i) => i !== index));

  return (
    <Field
      label="Depoimentos"
      htmlFor="product-reviews"
      hint="Aparecem na página do produto, com nome, cargo e cidade. Só depoimentos reais, de clientes de verdade. Autor e texto são obrigatórios; o resto é opcional."
    >
      <div id="product-reviews" className="flex flex-col gap-3">
        {value.map((item, idx) => (
          <div
            key={`review-${idx}`}
            className="rounded-lg border border-slate-200 bg-slate-50/60 p-3"
          >
            <div className="flex items-start gap-2">
              <input
                type="text"
                value={item.author}
                onChange={(e) => update(idx, { author: e.target.value })}
                placeholder="Autor *"
                aria-label={`Autor do depoimento ${idx + 1}`}
                className={INPUT_CLASS}
              />
              <RemoveRowButton
                onClick={() => remove(idx)}
                label={`Remover depoimento ${idx + 1}`}
              />
            </div>
            <div className="mt-2 grid gap-2 sm:grid-cols-3">
              <input
                type="text"
                value={item.role}
                onChange={(e) => update(idx, { role: e.target.value })}
                placeholder="Cargo (ex.: Professora)"
                aria-label={`Cargo ${idx + 1}`}
                className={INPUT_CLASS}
              />
              <input
                type="text"
                value={item.location}
                onChange={(e) => update(idx, { location: e.target.value })}
                placeholder="Local (ex.: SP)"
                aria-label={`Local ${idx + 1}`}
                className={INPUT_CLASS}
              />
              <select
                value={item.rating}
                onChange={(e) => update(idx, { rating: e.target.value })}
                aria-label={`Nota ${idx + 1}`}
                className={INPUT_CLASS}
              >
                <option value="">Sem nota</option>
                <option value="5">★★★★★ (5)</option>
                <option value="4">★★★★ (4)</option>
                <option value="3">★★★ (3)</option>
                <option value="2">★★ (2)</option>
                <option value="1">★ (1)</option>
              </select>
            </div>
            <textarea
              value={item.text}
              onChange={(e) => update(idx, { text: e.target.value })}
              placeholder="Depoimento *"
              rows="2"
              aria-label={`Texto do depoimento ${idx + 1}`}
              className={`${INPUT_CLASS} mt-2`}
            />
          </div>
        ))}
      </div>
      <button type="button" onClick={add} className={`${SECONDARY_BTN_CLASS} mt-2`}>
        <i className="bi bi-plus-lg" /> Adicionar depoimento
      </button>
    </Field>
  );
}

ReviewsEditor.propTypes = EDITOR_PROP_TYPES;

function Field({ label, htmlFor, children, hint, className = '' }) {
  return (
    <div className={className}>
      <label
        htmlFor={htmlFor}
        className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500"
      >
        {label}
      </label>
      {children}
      {hint ? <p className="mt-1 text-xs text-slate-500">{hint}</p> : null}
    </div>
  );
}

Field.propTypes = {
  label: PropTypes.string.isRequired,
  htmlFor: PropTypes.string.isRequired,
  children: PropTypes.node.isRequired,
  hint: PropTypes.string,
  className: PropTypes.string,
};

// Link de vídeo do YouTube aceito no lugar do arquivo (a página do produto
// incorpora o player — getYoutubeEmbedUrl em ProductDetailsPage.jsx).
const YOUTUBE_URL = /^https:\/\/(www\.)?(youtube\.com\/(watch\?v=|shorts\/)|youtu\.be\/)[\w-]{6,}/i;

function AssetUploader({ kind, accept, label, value, onChange, onRemove, pushToast }) {
  const inputRef = useRef(null);
  const [youtubeLink, setYoutubeLink] = useState('');
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState('');

  const isImage = kind === 'image';
  const hasValue = Boolean(value && value.trim());
  const displayName = hasValue ? deriveDisplayName(value) : '';

  function openPicker() {
    if (uploading) return;
    inputRef.current?.click();
  }

  async function handleFile(e) {
    const file = e.target.files?.[0];
    e.target.value = ''; // permite re-selecionar o mesmo arquivo depois
    if (!file) return;

    // Guard rail de performance (pendência §3.2): imagens pesadas degradam
    // LCP/CLS na vitrine. Bloqueia no front antes de gastar o upload. Vídeos
    // e arquivos continuam limitados só pelo bucket (50MB) no backend.
    if (kind === 'image' && file.size > IMAGE_MAX_BYTES) {
      const sizeKb = Math.round(file.size / 1024);
      const limitKb = Math.round(IMAGE_MAX_BYTES / 1024);
      const msg = `Imagem de ${sizeKb}kB excede o limite de ${limitKb}kB. Otimize (ex.: squoosh.app ou tinypng.com) antes de subir.`;
      setError(msg);
      pushToast(msg, 'error');
      return;
    }

    setUploading(true);
    setProgress(0);
    setError('');

    try {
      const result = await uploadProductAsset({
        kind,
        file,
        onProgress: setProgress,
      });
      onChange(result.url);
      // Concordância com o rótulo: "Imagem 1 enviada", "Vídeo 1 enviado" (ADM-34).
      pushToast(`${label} ${kind === 'image' ? 'enviada' : 'enviado'}.`, 'success');
    } catch (err) {
      const msg = err?.message || 'Falha no upload.';
      setError(msg);
      pushToast(msg, 'error');
    } finally {
      setUploading(false);
    }
  }

  function handleClear() {
    onChange('');
    setError('');
  }

  function applyYoutubeLink() {
    const link = String(youtubeLink || '').trim();
    if (!YOUTUBE_URL.test(link)) {
      setError('Cole um link do YouTube (youtube.com/watch?v=… ou youtu.be/…).');
      return;
    }
    setError('');
    setYoutubeLink('');
    onChange(link);
  }

  return (
    <div className="rounded-lg border border-slate-200 bg-slate-50/60 p-3">
      <div className="flex items-center gap-3">
        {isImage && hasValue ? (
          <img
            src={value}
            alt={`Preview de ${label}`}
            className="h-16 w-16 shrink-0 rounded-md bg-white object-contain ring-1 ring-slate-200"
            onError={(e) => {
              e.currentTarget.style.opacity = '0.3';
            }}
          />
        ) : (
          <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-md bg-white ring-1 ring-slate-200 text-slate-400">
            <i
              className={`bi ${isImage ? 'bi-image' : kind === 'video' ? 'bi-film' : 'bi-file-earmark-arrow-down'} text-2xl`}
            />
          </div>
        )}

        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium text-slate-800">
            {hasValue ? (
              displayName
            ) : (
              <span className="text-slate-500">Nenhum arquivo selecionado</span>
            )}
          </p>
          {hasValue ? (
            <p className="text-[11px] text-slate-500">Arquivo enviado.</p>
          ) : (
            <p className="text-[11px] text-slate-500">Clique em &quot;Escolher&quot;.</p>
          )}
          {uploading ? (
            <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-slate-200">
              <div
                className="h-full bg-brand-500 transition-all"
                style={{ width: `${progress}%` }}
              />
            </div>
          ) : null}
          {error ? <p className="mt-1 text-xs text-rose-600">{error}</p> : null}
        </div>

        <div className="flex shrink-0 flex-col gap-1.5">
          <button
            type="button"
            onClick={openPicker}
            disabled={uploading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-100 disabled:cursor-wait disabled:opacity-60"
          >
            <i
              className={`bi ${uploading ? 'bi-arrow-clockwise animate-spin' : hasValue ? 'bi-arrow-repeat' : 'bi-upload'}`}
            />
            {uploading ? `${progress}%` : hasValue ? 'Trocar' : 'Escolher'}
          </button>
          {hasValue && !uploading ? (
            <button
              type="button"
              onClick={handleClear}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-500 transition hover:bg-rose-50 hover:text-rose-700"
            >
              <i className="bi bi-trash" /> Limpar
            </button>
          ) : null}
          {onRemove ? (
            <button
              type="button"
              onClick={onRemove}
              disabled={uploading}
              aria-label="Remover slot"
              className="inline-flex items-center justify-center rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-500 transition hover:bg-rose-50 hover:text-rose-700 disabled:opacity-50"
            >
              <i className="bi bi-x-lg" />
            </button>
          ) : null}
        </div>
      </div>

      {kind === 'video' ? (
        // `div`, não `form` (M41): este bloco fica DENTRO do form do wizard
        // (ModalWizard). Form aninhado mandava o submit para o de fora — "Usar
        // link" e o Enter pulavam de passo e o link sumia sem aviso.
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <label className="sr-only" htmlFor={`${label}-youtube`}>
            Link do YouTube para {label}
          </label>
          <input
            id={`${label}-youtube`}
            type="url"
            value={youtubeLink}
            onChange={(event) => setYoutubeLink(event.target.value)}
            onKeyDown={(event) => {
              // Enter aqui usa o link; sem isso ele submeteria o wizard.
              if (event.key !== 'Enter') return;
              event.preventDefault();
              applyYoutubeLink();
            }}
            placeholder="Ou cole um link do YouTube"
            className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs"
          />
          <button
            type="button"
            onClick={applyYoutubeLink}
            className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
          >
            Usar link
          </button>
        </div>
      ) : null}

      <input ref={inputRef} type="file" accept={accept} onChange={handleFile} className="hidden" />
    </div>
  );
}

AssetUploader.propTypes = {
  kind: PropTypes.oneOf(['image', 'video', 'download']).isRequired,
  accept: PropTypes.string.isRequired,
  label: PropTypes.string.isRequired,
  value: PropTypes.string,
  onChange: PropTypes.func.isRequired,
  onRemove: PropTypes.func,
  pushToast: PropTypes.func.isRequired,
};

ProductWizard.propTypes = {
  isOpen: PropTypes.bool.isRequired,
  onClose: PropTypes.func.isRequired,
  onSubmit: PropTypes.func.isRequired,
  categories: PropTypes.arrayOf(
    PropTypes.shape({
      id: PropTypes.string.isRequired,
      name: PropTypes.string.isRequired,
    }),
  ),
  initialProduct: PropTypes.shape({
    id: PropTypes.string,
    name: PropTypes.string,
    category: PropTypes.string,
    categoryIds: PropTypes.arrayOf(PropTypes.string),
    formats: PropTypes.arrayOf(PropTypes.string),
    description: PropTypes.string,
    downloadUrl: PropTypes.string,
    price: PropTypes.oneOfType([PropTypes.string, PropTypes.number]),
    originalPrice: PropTypes.oneOfType([PropTypes.string, PropTypes.number]),
    images: PropTypes.arrayOf(PropTypes.string),
    videos: PropTypes.arrayOf(PropTypes.string),
    productType: PropTypes.string,
    isKit: PropTypes.bool,
    featured: PropTypes.bool,
    faq: PropTypes.array,
    reviews: PropTypes.array,
    benefits: PropTypes.array,
  }),
};
