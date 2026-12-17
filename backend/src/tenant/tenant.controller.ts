import {
  Controller,
  Post,
  Get,
  Put,
  Delete,
  Body,
  Param,
  UseGuards,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { TenantService, Tenant } from './tenant.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';

@ApiTags('Tenants')
@Controller('api/admin/tenants')
@UseGuards(JwtAuthGuard, RolesGuard)
@ApiBearerAuth()
export class TenantController {
  constructor(private readonly tenantService: TenantService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Create a new tenant' })
  @Roles('tenant_admin')
  async create(@Body() body: { name: string; domain: string; settings?: any }): Promise<Tenant> {
    return this.tenantService.createTenant(body);
  }

  @Get()
  @ApiOperation({ summary: 'List all tenants' })
  @Roles('tenant_admin')
  async list(): Promise<Tenant[]> {
    return this.tenantService.listTenants();
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get tenant by ID' })
  @Roles('tenant_admin')
  async get(@Param('id') id: string): Promise<Tenant> {
    const tenant = await this.tenantService.getTenant(id);
    if (!tenant) {
      throw new Error('Tenant not found');
    }
    return tenant;
  }

  @Put(':id')
  @ApiOperation({ summary: 'Update tenant' })
  @Roles('tenant_admin')
  async update(
    @Param('id') id: string,
    @Body() body: Partial<Tenant>
  ): Promise<Tenant> {
    return this.tenantService.updateTenant(id, body);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete tenant' })
  @Roles('tenant_admin')
  async delete(@Param('id') id: string): Promise<void> {
    return this.tenantService.deleteTenant(id);
  }
}