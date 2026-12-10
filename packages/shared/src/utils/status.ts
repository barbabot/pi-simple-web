const standardCostFormat = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
})

const subCentCostFormat = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 4,
})

export function formatCost(cost: number): string {
  const safeCost = Number.isFinite(cost) ? cost : 0
  return (safeCost > 0 && safeCost < 0.01 ? subCentCostFormat : standardCostFormat).format(safeCost)
}

export function formatTokens(count: number): string {
  const safeCount = Number.isFinite(count) ? count : 0
  if (safeCount < 1000)
    return safeCount.toString()
  if (safeCount < 10000)
    return `${(safeCount / 1000).toFixed(1)}k`
  if (safeCount < 1000000)
    return `${Math.round(safeCount / 1000)}k`
  if (safeCount < 10000000)
    return `${(safeCount / 1000000).toFixed(1)}M`
  return `${Math.round(safeCount / 1000000)}M`
}
