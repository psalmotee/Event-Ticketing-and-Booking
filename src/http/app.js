import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { Router } from './router.js';
import { DomainError } from '../domain/errors.js';
import { createMemoryRepository } from '../repositories/memory.js';
import {
  addTierService,
  createEventService,
  publishEventService,
  searchEventService,
  updateEventService,
  updateTierService,
} from '../services/eventService.js';
import {
  cancelBookingService,
  createBookingService,
  createTicketShareLinkService,
  getBookingService,
  getPublicTicketService,
  getTicketPdfService,
  listAttendeeBookingsService,
  listOrganizerBookingsService,
  listStaffCheckinsService,
  payBookingService,
  updateTicketAttendeeService,
} from '../services/bookingService.js';
import { createMockPaymentGateway } from '../lib/mockPaymentGateway.js';
import { checkinService } from '../services/checkinService.js';
import { registerAuthRoutes } from '../routes/auth.js';
import { requireRole, requireUser } from './guards.js';
import {
  acceptOfferService,
  cancelWaitlistService,
  joinWaitlistService,
  listUserWaitlistService,
} from '../services/waitlistService.js';
import { getOffers } from '../services/seatService.js';
import {
  calculateRefund,
  getRefundPercentage,
} from '../domain/refundPolicy.js';
import { clock } from '../lib/clock.js';
import { createNotification } from '../services/notificationService.js';
import { signTicketToken } from '../lib/ticketToken.js';
import { createTicketPdf } from '../lib/ticketPdf.js';
import QRCode from 'qrcode';

const MIME_TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
};

function sendJson(response, status, body, headers = {}) {
  const payload = JSON.stringify(body);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    ...headers,
  });
  response.end(payload);
}

function sendError(response, status, code, message) {
  sendJson(response, status, { error: { code, message } });
}

function sendDomainError(response, status, error) {
  sendJson(response, status, {
    error: {
      code: error.code,
      message: error.message,
      ...(error.details === undefined ? {} : { details: error.details }),
    },
  });
}

function errorStatus(code) {
  if (code === 'VALIDATION' || code === 'BAD_JSON' || code === 'INVALID') return 400;
  if (code === 'NOT_FOUND') return 404;
  if (code === 'FORBIDDEN') return 403;
  if (['UNAUTHENTICATED', 'INVALID_CREDENTIALS'].includes(code)) return 401;
  if (code === 'EMAIL_TAKEN') return 409;
  if (code === 'PAYMENT_DECLINED') return 402;
  if (['SOLD_OUT', 'INVALID_STATE', 'INVALID_TRANSITION', 'ALREADY_CANCELLED',
    'NOT_SOLD_OUT', 'ALREADY_ON_WAITLIST', 'OFFER_EXPIRED', 'BOOKING_EXPIRED',
    'DUPLICATE'].includes(code)) {
    return 409;
  }
  return 500;
}

function eventResponse(event) {
  return {
    ...event,
    tiers: [...event.tiers.values()],
  };
}

function registerApiRoutes(router, repository, paymentGateway) {
  router.add('POST', '/api/events', async (request, response, _params, body) => {
    const user = requireRole(requireUser(request), 'organizer');
    const event = await createEventService(repository, body, user.id);
    await createNotification(repository, {
      userId: user.id,
      type: 'event_created',
      title: 'Event created',
      message: `${event.title ?? event.name} is ready to manage.`,
      href: '/organizer.html',
    });
    sendJson(response, 201, eventResponse(event));
  });
  router.add('PATCH', '/api/events/:id', async (request, response, params, body) => {
    const user = requireRole(requireUser(request), 'organizer');
    const event = await updateEventService(repository, params.id, body, user.id);
    await createNotification(repository, {
      userId: user.id,
      type: 'event_updated',
      title: 'Event updated',
      message: `${event.title ?? event.name} was updated.`,
      href: '/organizer.html',
    });
    sendJson(response, 200, eventResponse(event));
  });
  router.add('POST', '/api/events/:id/tiers', async (request, response, params, body) => {
    const user = requireRole(requireUser(request), 'organizer');
    const tier = await addTierService(repository, params.id, body, user.id);
    await createNotification(repository, {
      userId: user.id,
      type: 'ticket_tier_created',
      title: 'Ticket tier created',
      message: `${tier.name} was added to the event.`,
      href: '/organizer.html',
    });
    sendJson(response, 201, tier);
  });
  router.add('PATCH', '/api/events/:id/tiers/:tierId', async (request, response, params, body) => {
    const user = requireRole(requireUser(request), 'organizer');
    const tier = await updateTierService(
      repository,
      params.id,
      params.tierId,
      body,
      user.id,
    );
    await createNotification(repository, {
      userId: user.id,
      type: 'ticket_tier_updated',
      title: 'Ticket tier updated',
      message: `${tier.name} was updated.`,
      href: '/organizer.html',
    });
    sendJson(response, 200, tier);
  });
  router.add('POST', '/api/events/:id/publish', async (request, response, params) => {
    const user = requireRole(requireUser(request), 'organizer');
    const event = await publishEventService(repository, params.id, user.id);
    await createNotification(repository, {
      userId: user.id,
      type: 'event_published',
      title: 'Event published',
      message: `${event.title ?? event.name} is now visible to attendees.`,
      href: '/organizer.html',
    });
    sendJson(response, 200, eventResponse(event));
  });
  router.get('/api/events', async (request, response) => {
    const url = new URL(request.url, 'http://localhost');
    const criteria = {};
    for (const key of ['q', 'city', 'from', 'to']) {
      if (url.searchParams.has(key)) criteria[key] = url.searchParams.get(key);
    }
    if (url.searchParams.has('maxPriceCents')) {
      criteria.maxPriceCents = Number(url.searchParams.get('maxPriceCents'));
    }
    if (url.searchParams.get('onlyAvailable') !== null) {
      criteria.onlyAvailable = url.searchParams.get('onlyAvailable') === 'true';
    }
    const events = await searchEventService(
      repository,
      criteria,
      url.searchParams.get('sortBy') ?? url.searchParams.get('sort') ?? 'date',
    );
    sendJson(response, 200, events);
  });
  router.get('/api/organizer/events', async (request, response) => {
    const user = requireRole(requireUser(request), 'organizer');
    const events = (await repository.listEvents())
      .filter((event) => event.organizerId === user.id)
      .map(eventResponse);
    sendJson(response, 200, events);
  });
  router.get('/api/organizer/bookings', async (request, response) => {
    const user = requireRole(requireUser(request), 'organizer');
    sendJson(response, 200, await listOrganizerBookingsService(repository, user.id));
  });
  router.add('POST', '/api/bookings', async (request, response, _params, body) => {
    const user = requireRole(requireUser(request), 'attendee');
    const booking = await createBookingService(repository, user.id, body);
    sendJson(response, 201, booking);
  });
  router.get('/api/bookings', async (request, response) => {
    const user = requireRole(requireUser(request), 'attendee');
    const bookings = await listAttendeeBookingsService(repository, user.id);
    const withCodes = await Promise.all(bookings.map(async (booking) => {
      const tickets = await Promise.all((booking.tickets ?? []).map(async (ticket) => ({
        ...ticket,
        ticketQr: ticket.ticketToken
          ? await QRCode.toDataURL(ticket.ticketToken, {
            errorCorrectionLevel: 'M',
            margin: 2,
            width: 220,
          })
          : null,
      })));
      return {
        ...booking,
        tickets,
        ticketQr: booking.ticketToken
          ? await QRCode.toDataURL(booking.ticketToken, {
          errorCorrectionLevel: 'M',
          margin: 2,
          width: 220,
        })
        : null,
      };
    }));
    sendJson(response, 200, withCodes);
  });
  router.get('/api/public/tickets/:token', async (_request, response, params) => {
    const ticket = await getPublicTicketService(repository, params.token);
    const ticketToken = signTicketToken(ticket.ticketCode, undefined, 0);
    const ticketQr = await QRCode.toDataURL(ticketToken, {
      errorCorrectionLevel: 'M',
      margin: 2,
      width: 220,
    });
    sendJson(response, 200, { ...ticket, ticketQr }, {
      'cache-control': 'no-store',
    });
  });
  router.add('POST', '/api/bookings/:reference/tickets/:ticketId/share-link', async (
    request,
    response,
    params,
  ) => {
    const user = requireRole(requireUser(request), 'attendee');
    const result = await createTicketShareLinkService(
      repository,
      user.id,
      params.reference,
      params.ticketId,
    );
    sendJson(response, 200, result, { 'cache-control': 'no-store' });
  });
  router.get('/api/bookings/:reference', async (request, response, params) => {
    const user = requireRole(requireUser(request), 'attendee');
    sendJson(response, 200, await getBookingService(repository, user.id, params.reference));
  });
  router.get('/api/bookings/:reference/tickets/:ticketId/pdf', async (
    request,
    response,
    params,
  ) => {
    const user = requireRole(requireUser(request), 'attendee');
    const ticket = await getTicketPdfService(
      repository,
      user.id,
      params.reference,
      params.ticketId,
    );
    const qrCode = await QRCode.toBuffer(
      signTicketToken(ticket.ticketCode, undefined, 0),
      { errorCorrectionLevel: 'M', width: 320, margin: 2 },
    );
    const pdf = await createTicketPdf(ticket, qrCode);
    response.writeHead(200, {
      'content-type': 'application/pdf',
      'content-length': pdf.length,
      'content-disposition': `attachment; filename="ticket-${ticket.ticketCode}.pdf"`,
      'cache-control': 'private, no-store',
      'x-content-type-options': 'nosniff',
    });
    response.end(pdf);
  });
  router.add('PATCH', '/api/bookings/:reference/tickets/:ticketId', async (
    request,
    response,
    params,
    body,
  ) => {
    const user = requireRole(requireUser(request), 'attendee');
    const ticket = await updateTicketAttendeeService(
      repository,
      user.id,
      params.reference,
      params.ticketId,
      body,
    );
    sendJson(response, 200, ticket);
  });
  router.add('POST', '/api/bookings/:reference/tickets/:ticketId/share-link', async (
    request,
    response,
    params,
  ) => {
    const user = requireRole(requireUser(request), 'attendee');
    const result = await createTicketShareLinkService(
      repository,
      user.id,
      params.reference,
      params.ticketId,
    );
    sendJson(response, 200, result, { 'cache-control': 'no-store' });
  });
  router.add('POST', '/api/bookings/:reference/pay', async (request, response, params, body) => {
    const user = requireRole(requireUser(request), 'attendee');
    const booking = await payBookingService(
      repository,
      paymentGateway,
      user.id,
      params.reference,
      body,
    );
    sendJson(response, 200, booking);
  });
  router.add('POST', '/api/bookings/:reference/cancel', async (request, response, params, body) => {
    const user = requireRole(requireUser(request), 'attendee');
    const booking = await cancelBookingService(
      repository,
      user.id,
      params.reference,
      { quantity: body?.quantity },
    );
    sendJson(response, 200, booking);
  });
  router.get('/api/bookings/:reference/refund-preview', async (request, response, params) => {
    const user = requireRole(requireUser(request), 'attendee');
    const booking = await getBookingService(repository, user.id, params.reference);
    if (booking.status !== 'paid') {
      sendJson(response, 200, { refundCents: 0 });
      return;
    }
    const event = await repository.getEvent(booking.eventId);
    const now = await repository.getCurrentTime?.() ?? clock.now();
    const refundPolicy = {
      startsAt: event?.date,
      now,
    };
    const refundPercentage = getRefundPercentage(refundPolicy);
    const refundCents = calculateRefund({
      amountCents: booking.amountCents,
      ...refundPolicy,
    });
    sendJson(response, 200, { refundCents, refundPercentage });
  });
  router.add('POST', '/api/waitlist', async (request, response, _params, body) => {
    const user = requireRole(requireUser(request), 'attendee');
    const entry = await joinWaitlistService(
      repository,
      user.id,
      body,
    );
    sendJson(response, 201, entry);
  });
  router.get('/api/waitlist', async (request, response) => {
    const user = requireRole(requireUser(request), 'attendee');
    sendJson(response, 200, await listUserWaitlistService(repository, user.id));
  });
  router.add('POST', '/api/waitlist/:waitlistId/cancel', async (request, response, params) => {
    const user = requireRole(requireUser(request), 'attendee');
    sendJson(response, 200, await cancelWaitlistService(
      repository,
      user.id,
      params.waitlistId,
    ));
  });
  router.get('/api/waitlist/offers', async (request, response) => {
    const user = requireRole(requireUser(request), 'attendee');
    const offers = [...getOffers(repository.domainStore).values()]
      .filter((offer) => offer.userId === user.id);
    sendJson(response, 200, offers);
  });
  router.add('POST', '/api/waitlist/offers/:offerId/accept', async (request, response, params) => {
    const user = requireRole(requireUser(request), 'attendee');
    const offer = await acceptOfferService(
      repository,
      user.id,
      params.offerId,
    );
    sendJson(response, 200, offer);
  });
  router.add('POST', '/api/waitlist/:offerId/accept', async (request, response, params) => {
    const user = requireRole(requireUser(request), 'attendee');
    const offer = await acceptOfferService(
      repository,
      user.id,
      params.offerId,
    );
    sendJson(response, 200, offer);
  });
  router.add('POST', '/api/checkin', async (request, response, _params, body) => {
    const booking = await checkinService(repository, body?.code, {
      request,
      eventId: body?.eventId,
    });
    sendJson(response, 200, booking);
  });
  router.get('/api/staff/checkins', async (request, response) => {
    requireRole(requireUser(request), 'staff');
    sendJson(response, 200, await listStaffCheckinsService(repository));
  });
  router.get('/api/notifications', async (request, response) => {
    const user = requireUser(request);
    sendJson(response, 200, await repository.listNotifications(user.id));
  });
  router.add('POST', '/api/notifications/read-all', async (request, response) => {
    const user = requireUser(request);
    await repository.markAllNotificationsRead(user.id, clock.now().toISOString());
    sendJson(response, 200, { success: true });
  });
  router.add('POST', '/api/notifications/:notificationId/read', async (
    request,
    response,
    params,
  ) => {
    const user = requireUser(request);
    const updated = await repository.markNotificationRead(
      user.id,
      params.notificationId,
      clock.now().toISOString(),
    );
    if (!updated) throw new DomainError('NOT_FOUND', 'Notification not found');
    sendJson(response, 200, { success: true });
  });
}

async function readJsonBody(request) {
  if (!request.headers['content-type']?.toLowerCase().includes('application/json')) {
    return undefined;
  }
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString('utf8');
  if (text.trim() === '') return undefined;
  try {
    return JSON.parse(text);
  } catch {
    const error = new Error('Request body contains invalid JSON');
    error.code = 'BAD_JSON';
    throw error;
  }
}

function safeFilePath(publicRoot, pathname) {
  let decodedPath;
  try {
    decodedPath = decodeURIComponent(pathname);
  } catch {
    return undefined;
  }
  const root = resolve(publicRoot);
  const candidate = resolve(root, `.${decodedPath}`);
  if (candidate !== root && !candidate.startsWith(`${root}${sep}`)) return undefined;
  return candidate;
}

async function serveStatic(request, response, publicRoot, pathname) {
  const requestedPath = safeFilePath(publicRoot, pathname);
  if (!requestedPath) {
    sendError(response, 404, 'NOT_FOUND', 'Resource not found');
    return;
  }

  let filePath;
  let fileStats;
  try {
    const root = await realpath(publicRoot);
    filePath = await realpath(requestedPath);
    if (filePath !== root && !filePath.startsWith(`${root}${sep}`)) {
      sendError(response, 404, 'NOT_FOUND', 'Resource not found');
      return;
    }
    fileStats = await stat(filePath);
    if (fileStats.isDirectory()) {
      filePath = resolve(filePath, 'index.html');
      filePath = await realpath(filePath);
      if (filePath !== root && !filePath.startsWith(`${root}${sep}`)) {
        sendError(response, 404, 'NOT_FOUND', 'Resource not found');
        return;
      }
      fileStats = await stat(filePath);
    }
    if (!fileStats.isFile()) throw new Error('Not a file');
  } catch {
    sendError(response, 404, 'NOT_FOUND', 'Resource not found');
    return;
  }

  const headers = {
    'content-type': MIME_TYPES[extname(filePath).toLowerCase()] ?? 'application/octet-stream',
    'content-length': fileStats.size,
  };
  if (pathname === '/shared-ticket.html') {
    headers['cache-control'] = 'no-store';
    headers['referrer-policy'] = 'no-referrer';
  }
  response.writeHead(200, headers);
  if (request.method === 'HEAD') {
    response.end();
  } else {
    createReadStream(filePath).pipe(response);
  }
}

export function createApp({
  publicDir = resolve('public'),
  router = new Router(),
  repository = createMemoryRepository(),
  paymentGateway = createMockPaymentGateway(),
} = {}) {
  router.get('/health', (_request, response) => {
    sendJson(response, 200, { status: 'ok' });
  });
  registerAuthRoutes(router, repository);
  registerApiRoutes(router, repository, paymentGateway);

  return async function app(request, response) {
    try {
      const body = await readJsonBody(request);
      const url = new URL(request.url, 'http://localhost');
      const match = router.match(request.method, url.pathname);
      if (match) {
        await match.handler(request, response, match.params, body);
        return;
      }

      if (url.pathname === '/health' && request.method !== 'GET') {
        sendError(response, 404, 'NOT_FOUND', 'Route not found');
        return;
      }
      if (url.pathname.startsWith('/api')) {
        sendError(response, 404, 'NOT_FOUND', 'Route not found');
        return;
      }
      if (request.method === 'GET' || request.method === 'HEAD') {
        await serveStatic(request, response, publicDir, url.pathname);
        return;
      }
      sendError(response, 404, 'NOT_FOUND', 'Route not found');
    } catch (error) {
      if (error?.code === 'BAD_JSON') {
        sendError(response, 400, 'BAD_JSON', error.message);
        return;
      }
      if (error instanceof DomainError) {
        sendDomainError(response, errorStatus(error.code), error);
        return;
      }
      if (!response.headersSent) {
        sendError(response, 500, 'INTERNAL_ERROR', 'Internal server error');
      } else {
        response.destroy();
      }
    }
  };
}
