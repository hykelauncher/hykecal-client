/**
 * A thin, typed wrapper over HykeCal's REST API — one function per endpoint,
 * no UI, no framework dependency. Any project decides its own booking flow;
 * this just saves everyone from hand-rolling `fetch` calls and re-deriving
 * the request/response shapes.
 *
 * Public endpoints (event types, slots, creating/cancelling a booking) need
 * no `apiKey` and are safe to call from browser code. `admin.*` methods
 * require `apiKey` and are meant for server-to-server use only — the same
 * key that unlocks HykeCal's own dashboard should never end up in client-side
 * JS shipped to a browser.
 */

export class HykeCalApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "HykeCalApiError";
    this.status = status;
  }
}

export type EventType = {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  durationMinutes: number;
  bufferBeforeMinutes: number;
  bufferAfterMinutes: number;
  active: boolean;
  createdAt: string;
  updatedAt: string;
};

/** The shape the public, unauthenticated event-types list returns. */
export type PublicEventType = Pick<EventType, "slug" | "name" | "description" | "durationMinutes">;

export type WeeklyRule = {
  id: string;
  dayOfWeek: number; // 0 = Sunday .. 6 = Saturday
  startMinute: number; // minutes since local midnight
  endMinute: number;
  createdAt: string;
};

export type AvailabilityOverride = {
  id: string;
  date: string; // "YYYY-MM-DD"
  isClosed: boolean;
  startMinute: number | null;
  endMinute: number | null;
  note: string | null;
  createdAt: string;
};

export type Booking = {
  id: string;
  eventTypeId: string;
  inviteeName: string;
  inviteeEmail: string;
  notes: string | null;
  startAt: string;
  endAt: string;
  status: "confirmed" | "cancelled";
  cancelledAt: string | null;
  createdAt: string;
  eventType?: EventType;
};

export type CreateBookingInput = {
  eventTypeSlug: string;
  /** A UTC instant — a `Date`, or an ISO 8601 string. */
  start: string | Date;
  name: string;
  email: string;
  notes?: string;
};

export type CreateEventTypeInput = {
  slug: string;
  name: string;
  description?: string;
  durationMinutes: number;
  bufferBeforeMinutes?: number;
  bufferAfterMinutes?: number;
};

export type UpdateEventTypeInput = Partial<CreateEventTypeInput> & { active?: boolean };

export type CreateOverrideInput = {
  date: string; // "YYYY-MM-DD"
  isClosed: boolean;
  startMinute?: number;
  endMinute?: number;
  note?: string;
};

export type ListBookingsFilters = {
  from?: string;
  to?: string;
  status?: "confirmed" | "cancelled";
};

export type HykeCalClientOptions = {
  /** Where HykeCal is deployed, e.g. "https://hykecal.vercel.app". */
  baseUrl: string;
  /** Required only for `admin.*` methods. Never expose this in browser code. */
  apiKey?: string;
};

function toIso(value: string | Date): string {
  return typeof value === "string" ? value : value.toISOString();
}

async function request<T>(url: string, init: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  if (response.status === 204) return undefined as T;

  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = typeof body?.error === "string" ? body.error : response.statusText;
    throw new HykeCalApiError(response.status, message);
  }
  return body as T;
}

export function createHykeCalClient(options: HykeCalClientOptions) {
  const base = options.baseUrl.replace(/\/+$/, "");

  function adminHeaders(): HeadersInit {
    if (!options.apiKey) {
      throw new Error("createHykeCalClient: `apiKey` is required for admin.* methods.");
    }
    return { "Content-Type": "application/json", Authorization: `Bearer ${options.apiKey}` };
  }

  return {
    /** Active event types — no auth needed. */
    async listEventTypes(): Promise<PublicEventType[]> {
      const data = await request<{ eventTypes: PublicEventType[] }>(`${base}/api/v1/event-types`, {});
      return data.eventTypes;
    },

    /** Available UTC instants for an event type between `from` and `to` (max 31 days apart). */
    async getSlots(slug: string, from: string | Date, to: string | Date): Promise<Date[]> {
      const url = `${base}/api/v1/event-types/${encodeURIComponent(slug)}/slots?from=${encodeURIComponent(toIso(from))}&to=${encodeURIComponent(toIso(to))}`;
      const data = await request<{ slots: string[] }>(url, {});
      return data.slots.map((s) => new Date(s));
    },

    /** Books a slot. Throws `HykeCalApiError` (status 409) if it's no longer available. */
    async createBooking(input: CreateBookingInput): Promise<{ id: string; cancelUrl: string }> {
      return request(`${base}/api/v1/bookings`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...input, start: toIso(input.start) }),
      });
    },

    /** Cancels a booking as the visitor who made it, using the token from `createBooking`'s `cancelUrl`. */
    async cancelBooking(id: string, token: string): Promise<void> {
      await request<void>(
        `${base}/api/v1/bookings/${encodeURIComponent(id)}?token=${encodeURIComponent(token)}`,
        { method: "DELETE" },
      );
    },

    /** Owner-authenticated methods. Server-to-server only — requires `apiKey`. */
    admin: {
      async listEventTypes(): Promise<EventType[]> {
        const data = await request<{ eventTypes: EventType[] }>(`${base}/api/v1/admin/event-types`, {
          headers: adminHeaders(),
        });
        return data.eventTypes;
      },

      async createEventType(input: CreateEventTypeInput): Promise<EventType> {
        const data = await request<{ eventType: EventType }>(`${base}/api/v1/admin/event-types`, {
          method: "POST",
          headers: adminHeaders(),
          body: JSON.stringify(input),
        });
        return data.eventType;
      },

      async updateEventType(id: string, input: UpdateEventTypeInput): Promise<EventType> {
        const data = await request<{ eventType: EventType }>(
          `${base}/api/v1/admin/event-types/${encodeURIComponent(id)}`,
          { method: "PATCH", headers: adminHeaders(), body: JSON.stringify(input) },
        );
        return data.eventType;
      },

      async deleteEventType(id: string): Promise<void> {
        await request<void>(`${base}/api/v1/admin/event-types/${encodeURIComponent(id)}`, {
          method: "DELETE",
          headers: adminHeaders(),
        });
      },

      async getAvailability(): Promise<{ weekly: WeeklyRule[]; overrides: AvailabilityOverride[] }> {
        return request(`${base}/api/v1/admin/availability`, { headers: adminHeaders() });
      },

      /** Full replace of the weekly grid — not a per-rule edit. */
      async setWeeklyRules(
        rules: { dayOfWeek: number; startMinute: number; endMinute: number }[],
      ): Promise<void> {
        await request<void>(`${base}/api/v1/admin/availability/weekly`, {
          method: "PUT",
          headers: adminHeaders(),
          body: JSON.stringify({ rules }),
        });
      },

      async createOverride(input: CreateOverrideInput): Promise<AvailabilityOverride> {
        const data = await request<{ override: AvailabilityOverride }>(
          `${base}/api/v1/admin/availability/overrides`,
          { method: "POST", headers: adminHeaders(), body: JSON.stringify(input) },
        );
        return data.override;
      },

      async deleteOverride(id: string): Promise<void> {
        await request<void>(`${base}/api/v1/admin/availability/overrides/${encodeURIComponent(id)}`, {
          method: "DELETE",
          headers: adminHeaders(),
        });
      },

      async listBookings(filters: ListBookingsFilters = {}): Promise<Booking[]> {
        const query = new URLSearchParams(
          Object.entries(filters).filter(([, v]) => v != null) as [string, string][],
        ).toString();
        const data = await request<{ bookings: Booking[] }>(
          `${base}/api/v1/admin/bookings${query ? `?${query}` : ""}`,
          { headers: adminHeaders() },
        );
        return data.bookings;
      },

      /** Owner-initiated cancellation — no token required, unlike the public `cancelBooking`. */
      async cancelBooking(id: string): Promise<void> {
        await request<void>(`${base}/api/v1/admin/bookings/${encodeURIComponent(id)}`, {
          method: "DELETE",
          headers: adminHeaders(),
        });
      },
    },
  };
}

export type HykeCalClient = ReturnType<typeof createHykeCalClient>;
