export function TextShimmer({ children }: { children: string }) {
  return (
    <span className="text-shimmer" role="status">
      {children}
    </span>
  );
}
