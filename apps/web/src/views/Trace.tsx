import { colourOf } from '../lib/colours';

/** One end of a payment as the services logged it. */
export interface TraceEnd {
  /** Tag of the source address the services saw. */
  source?: string;
  /** Requests per service. */
  counts: Partial<Record<Service, number>>;
  /** Requests that named the account that made the deposit. */
  namesDepositor?: number;
}

export type Service = 'rpc' | 'asp' | 'relayer' | 'faucet';

const SERVICES: { id: Service; name: string; role: string }[] = [
  { id: 'rpc', name: 'RPC', role: 'reads the chain, sends transactions' },
  { id: 'asp', name: 'ASP', role: 'approves deposits' },
  { id: 'relayer', name: 'Relayer', role: 'submits the payment' },
  { id: 'faucet', name: 'Faucet', role: 'paid the invoice' },
];

export function Squares({ count, colour, marked = 0, mark }: { count: number; colour: string; marked?: number; mark?: string }) {
  return (
    <span className="squares" role="img" aria-label={`${count} ${count === 1 ? 'request' : 'requests'}${marked ? `, ${marked} naming the depositor` : ''}`}>
      {Array.from({ length: count }, (_, i) => (
        <i key={i} style={{ background: colour }}>
          {i < marked ? <b style={{ background: mark }} /> : null}
        </i>
      ))}
    </span>
  );
}

/**
 * Draws both ends of a payment, one square per request, coloured by the source address each service saw.
 * The same colour on both sides means the services can join them. A square with another colour inside names
 * the other end in its own text.
 */
export function Trace({ deposit, payment }: { deposit: TraceEnd; payment: TraceEnd }) {
  const colour = colourOf([deposit.source, payment.source].filter((s): s is string => Boolean(s)));
  const ends = [
    { title: 'Deposit', end: deposit },
    { title: 'Payment', end: payment },
  ];
  return (
    <table className="trace">
      <thead>
        <tr>
          <th scope="col">
            <span className="visually-hidden">Service</span>
          </th>
          {ends.map(({ title, end }) => (
            <th key={title} scope="col">
              <span className="end-title">{title}</span>
              <span className="end-source">
                {end.source ? (
                  <>
                    <i className="swatch" style={{ background: colour(end.source) }} /> came from {end.source.replace('src-', '')}
                  </>
                ) : (
                  'nothing sent yet'
                )}
              </span>
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {SERVICES.map((service) => (
          <tr key={service.id}>
            <th scope="row">
              {service.name}
              <small>{service.role}</small>
            </th>
            {ends.map(({ title, end }) => (
              <td key={title}>
                {end.source && end.counts[service.id] ? (
                  <Squares
                    count={end.counts[service.id]!}
                    colour={colour(end.source)}
                    marked={service.id === 'rpc' ? end.namesDepositor : 0}
                    mark={deposit.source ? colour(deposit.source) : undefined}
                  />
                ) : null}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
