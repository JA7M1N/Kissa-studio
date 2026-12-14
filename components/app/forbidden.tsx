export function Forbidden({ what }: { what: string }) {
  return (
    <div className="mx-auto max-w-md py-16 text-center">
      <h1 className="text-xl font-semibold">You don&apos;t have access to {what}</h1>
      <p className="mt-2 text-sm text-muted-foreground">
        Ask a workspace owner or admin if you need it.
      </p>
    </div>
  );
}
