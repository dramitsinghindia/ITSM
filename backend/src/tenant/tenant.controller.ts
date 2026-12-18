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
  NotFoundException,
  ParseUUIDPipe,
} from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { IsNotEmpty, IsObject, IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import { TenantService, Tenant } from './tenant.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { User } from '../auth/auth.service';

class CreateTenantDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  name!: string;

  @Matches(/^[a-z0-9-]{3,40}$/)
  slug!: string;

  @IsOptional()
  @IsObject()
  settings?: Record<string, unknown>;
}

class UpdateTenantDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  name?: string;

  @IsOptional()
  @IsObject()
  settings?: Record<string, unknown>;
}

@ApiTags('admin')
@Controller('admin/tenants')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('tenant_admin')
@ApiBearerAuth()
export class TenantController {
  constructor(private readonly tenantService: TenantService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Create a new tenant (requires PG_PROVISIONING_USER)' })
  async create(@Body() body: CreateTenantDto): Promise<Tenant> {
    return this.tenantService.createTenant(body);
  }

  @Get()
  @ApiOperation({ summary: 'List tenants visible to the caller (their own)' })
  async list(@CurrentUser() user: User): Promise<Tenant[]> {
    return [await this.tenantService.getOwnTenant(user.tenantId)];
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get tenant by ID' })
  async get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: User): Promise<Tenant> {
    if (id !== user.tenantId) throw new NotFoundException('Tenant not found');
    return this.tenantService.getOwnTenant(user.tenantId);
  }

  @Put(':id')
  @ApiOperation({ summary: "Update the caller's own tenant (name, settings)" })
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateTenantDto,
    @CurrentUser() user: User,
  ): Promise<Tenant> {
    if (id !== user.tenantId) throw new NotFoundException('Tenant not found');
    return this.tenantService.updateOwnTenant(user.tenantId, body);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete tenant (requires PG_PROVISIONING_USER)' })
  async delete(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.tenantService.deleteTenant(id);
  }
}
