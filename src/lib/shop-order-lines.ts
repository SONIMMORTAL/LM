/** The existing order_items table holds merchandise and the separate checkout charges. */
export const SALES_TAX_LINE = "Sales tax";

export function isProductLine(item: { product_name: string }): boolean {
    return item.product_name !== SALES_TAX_LINE && !item.product_name.startsWith("Shipping (");
}
