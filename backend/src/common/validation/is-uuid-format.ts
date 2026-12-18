import { Matches, ValidationOptions } from 'class-validator';

/**
 * 8-4-4-4-12 hex, any version/variant: the same shape PostgreSQL's uuid type
 * accepts. class-validator's @IsUUID() also checks RFC 4122 version bits and
 * rejects valid database ids such as the seeded 00000000-...-000000000001.
 */
export const UUID_FORMAT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const IsUuidFormat = (options?: ValidationOptions) =>
  Matches(UUID_FORMAT, { message: '$property must be a UUID', ...options });
