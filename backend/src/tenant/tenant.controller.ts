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
  @Matches(/^[a-z0-9-]{3,40}$/)
  slug?: string;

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
  @ApiOperation({ summary: 'Create a new tenant' })
  async create(@Body() body: CreateTenantDto): Promise<Tenant> {
    return this.tenantService.createTenant(body);
  }

  @Get()
  @ApiOperation({ summary: 'List all tenants' })
  async list(): Promise<Tenant[]> {
    return this.tenantService.listTenants();
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get tenant by ID' })
  async get(@Param('id', ParseUUIDPipe) id: string): Promise<Tenant> {
    const tenant = await this.tenantService.getTenant(id);
    if (!tenant) {
      throw new NotFoundException('Tenant not found');
    }
    return tenant;
  }

  @Put(':id')
  @ApiOperation({ summary: 'Update tenant' })
  async update(@Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateTenantDto): Promise<Tenant> {
    return this.tenantService.updateTenant(id, body);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete tenant' })
  async delete(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.tenantService.deleteTenant(id);
  }
}
