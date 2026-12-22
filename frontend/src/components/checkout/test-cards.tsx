/** The Stripe test cards, as a small mono hint under the payment form. */
export function TestCards({ simulated }: { simulated: boolean }) {
  return (
    <div className="flex flex-col gap-2 rounded-sm bg-sunken px-4 py-3 font-mono text-meta text-muted ring-1 ring-inset ring-line">
      <p className="uppercase">{simulated ? "Test cards, once Stripe keys are set" : "Test mode · no real money moves"}</p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-5 gap-y-1">
        <dt className="text-fg">4242 4242 4242 4242</dt>
        <dd>Any future date, any CVC</dd>
        <dt className="text-fg">4000 0035 6000 0008</dt>
        <dd>India card</dd>
      </dl>
    </div>
  );
}
