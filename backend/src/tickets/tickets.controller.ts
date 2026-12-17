import { Controller, Get, Post, Param, Body, Query, Res, Req, UseGuards } from '@nestjs/common';
import { Response, Request } from 'express';
import { TicketsService, TicketStatus } from './tickets.service';

@Controller('api')
export class TicketsController {
  constructor(private readonly ticketsService: TicketsService) {}

  @Get('tickets')
  async listQueue(
    @Query('queue') queue: string,
    @Query('open') open: string,
    @Req() req: Request
  ) {
    const userId = (req as any).user?.id || '00000000-0000-0000-0000-000000000001';
    return this.ticketsService.listQueue(queue || 'my-groups', userId);
  }

  @Get('tickets/stream')
  async streamTickets(
    @Query('queue') queue: string,
    @Res() res: Response,
    @Req() req: Request
  ) {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    res.write(`event: connected\ndata: ${JSON.stringify({ queue })}\n\n`);

    const interval = setInterval(() => {
      res.write(`:keepalive\n\n`);
    }, 15000);

    req.on('close', () => {
      clearInterval(interval);
    });
  }

  @Get('tickets/:id/activity')
  async getActivity(@Param('id') id: string) {
    return this.ticketsService.getActivity(id);
  }

  @Post('tickets/:id/comments')
  async addComment(
    @Param('id') id: string,
    @Body() body: { body: string; internal: boolean },
    @Req() req: Request
  ) {
    const userId = (req as any).user?.id || '00000000-0000-0000-0000-000000000001';
    return this.ticketsService.addComment(id, body.body, body.internal, userId);
  }

  @Post('tickets/:id/transition')
  async transition(
    @Param('id') id: string,
    @Body() body: { to: TicketStatus; version: number; note?: string },
    @Req() req: Request
  ) {
    const userId = (req as any).user?.id || '00000000-0000-0000-0000-000000000001';
    return this.ticketsService.transition(id, body.to, body.version, body.note, userId);
  }

  @Post('tickets/:id/triage/accept')
  async acceptTriage(
    @Param('id') id: string,
    @Body() body: { version: number },
    @Req() req: Request
  ) {
    const userId = (req as any).user?.id || '00000000-0000-0000-0000-000000000001';
    return this.ticketsService.acceptTriage(id, body.version, userId);
  }
}
