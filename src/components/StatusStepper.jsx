import PropTypes from 'prop-types';

export function StatusStepper({ activeStep, description = '', steps }) {
  return (
    <section
      aria-label="Progresso do processo"
      className="rounded-2xl border border-slate-200 bg-white p-3 shadow-sm sm:p-5"
    >
      {/* No celular os três passos ficam LADO A LADO (círculo em cima, nome
          embaixo) e a descrição de cada um some: empilhados, eles ocupavam
          ~330 px antes do primeiro campo do checkout. A frase do passo atual
          continua logo abaixo, em `description`. */}
      <ol className="grid grid-cols-3 gap-1.5 sm:gap-3">
        {steps.map((step, index) => {
          const isActive = index === activeStep;
          const isComplete = index < activeStep;

          const circleClasses = isComplete
            ? 'bg-emerald-500 text-white'
            : isActive
              ? 'bg-brand-600 text-white shadow-brand'
              : 'bg-slate-100 text-slate-500';

          return (
            <li
              key={step.label}
              aria-current={isActive ? 'step' : undefined}
              className={`flex flex-col items-center gap-1.5 rounded-xl px-1 py-2 text-center ring-1 transition sm:flex-row sm:items-start sm:gap-3 sm:p-3 sm:text-left ${
                isActive ? 'bg-brand-50/60 ring-brand-200' : 'ring-slate-100'
              }`}
            >
              <span
                className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-sm font-bold sm:h-9 sm:w-9 ${circleClasses}`}
              >
                {isComplete ? <i className="bi bi-check2" aria-hidden="true" /> : index + 1}
              </span>
              <div className="min-w-0">
                <strong className="block text-xs font-semibold text-slate-900 sm:text-sm">
                  {step.label}
                </strong>
                <p className="hidden text-xs text-slate-500 sm:block">{step.description}</p>
              </div>
            </li>
          );
        })}
      </ol>
      {description ? (
        <p className="mt-2 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600 sm:mt-3">
          {description}
        </p>
      ) : null}
    </section>
  );
}

StatusStepper.propTypes = {
  activeStep: PropTypes.number.isRequired,
  description: PropTypes.string,
  steps: PropTypes.arrayOf(
    PropTypes.shape({
      description: PropTypes.string.isRequired,
      label: PropTypes.string.isRequired,
    }),
  ).isRequired,
};
