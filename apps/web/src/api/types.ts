export type Table = { id: string; name: string; active: boolean };

export type StationType = "KITCHEN" | "BAR" | "OTHER";
export type Station = { id: string; name: string; type: StationType; active: boolean };

export type MenuCategory = { id: string; name: string; sortOrder: number; active: boolean };

export type MenuItem = {
  id: string;
  name: string;
  priceCents?: number;
  soldOut: boolean;
  active: boolean;
  categoryId: string;
  stationId: string;
  category?: MenuCategory;
  station?: Station;
};

export type OrderStatus = "OPEN" | "DONE" | "CANCELED";
export type PaymentStatus = "UNPAID" | "PAID";
export type OrderLineStatus = "OPEN" | "IN_PROGRESS" | "DONE" | "CANCELED";

export type OrderLine = {
  id: string;
  qty: number;
  note?: string | null;
  status: OrderLineStatus;
  unitPriceCents?: number;
  menuItemId: string;
  stationId: string;
  menuItem?: MenuItem;
  station?: Station;
};

export type Order = {
  id: string;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  paidAt?: string | null;
  createdAt: string;
  createdByName: string;
  tableId?: string;
  table?: Table;
  lines: OrderLine[];
};

export type Bootstrap = {
  tables: Table[];
  stations: Station[];
  categories: MenuCategory[];
  items: MenuItem[];
};

export type Role = "WAITER" | "KITCHEN" | "BAR" | "CASHIER" | "ADMIN";

export type Me = { user: { id: string; name: string; roles: Role[] } };

export type User = {
  id: string;
  name: string;
  roles: Role[];
  active: boolean;
};

// For public login endpoint - minimal user info for card selection
export type LoginUser = {
  id: string;
  name: string;
  roles: Role[];
};

export type NetworkAddress = {
  address: string;
  interfaceName: string;
  url: string;
  loginUrl: string;
  isPreferred: boolean;
};

export type NetworkInfo = {
  port: number;
  hostname: string;
  primaryUrl: string | null;
  primaryLoginUrl: string | null;
  urls: NetworkAddress[];
};
