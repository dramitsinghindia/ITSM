import { Controller, Get, Post, Param, Body, Query, Res, Req, UseGuards } from '@nestjs/common';
import { Response, Request } from 'express';
import { TicketsService, TicketStatus } from './tickets.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { User } from '../auth/auth.service';

@UseGuards(JwtAuthGuard)
@Controller()
export class TicketsController {
  constructor(private readonly ticketsService: TicketsService) {}

  @Get('tickets')
  async listQueue(
    @Query('queue') queue: string,
    @Query('open') open: string,
    @CurrentUser() user: User
  ) {
    const openOnly = open !== 'false';
    return this.ticketsService.listQueue(queue || 'my-groups', user.id, openOnly);
  }

  @Get('tickets/stream')
  async streamTickets(
    @Query('queue') queue: string,
    @Res() res: Response,
    @CurrentUser() user: User
  ) {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    res.write(`event: connected\ndata: ${JSON.stringify({ queue })}\n\n`);

    const interval = setInterval(() => {
      res.write(`:keepalive\n\n`);
    }, 15000);

    res.on('close', () => {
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
    @CurrentUser() user: User
  ) {
    return this.ticketsService.addComment(id, body.body, body.internal, user.id);
  }

  @Post('tickets/:id/transition')
  async transition(
    @Param('id') id: string,
    @Body() body: { to: TicketStatus; version: number; note?: string },
    @CurrentUser() user: User
  ) {
    return this.ticketsService.transition(id, body.to, body.version, body.note, user.id);
  }

  @Post('tickets/:id/triage/accept')
  async acceptTriage(
    @Param('id') id: string,
    @Body() body: { version: number },
    @CurrentUser() user: User
  ) {
    return this.ticketsService.acceptTriage(id, body.version, user.id);
  }
}
