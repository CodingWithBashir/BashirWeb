/**
 * Contract Testing — verify that API responses match expected schemas and
 * detect breaking changes across frontend/backend.
 *
 * Validates JSON responses against schema definitions, compares response
 * shapes across versions, and reports breaking changes.
 */

import { ValidationError } from '@dream_engine/core';

export type SchemaType = 'string' | 'number' | 'boolean' | 'object' | 'array' | 'null' | 'any';

export interface SchemaField {
  type: SchemaType;
  required?: boolean;
  description?: string;
  properties?: Record<string, SchemaField>;
  items?: SchemaField;
  enum?: (string | number | boolean)[];
}

export interface ContractTestResult {
  endpoint: string;
  /** Whether the response matches the schema. */
  passed: boolean;
  /** Validation errors. */
  errors: string[];
  /** Response status code. */
  statusCode: number;
  /** Response validation summary. */
  summary: {
    fieldsValidated: number;
    fieldsMissing: number;
    fieldsTypeMismatch: number;
  };
}

export interface BreakingChange {
  endpoint: string;
  changeType: 'removed' | 'type-changed' | 'required-added' | 'enum-changed';
  field: string;
  oldValue: string;
  newValue: string;
  description: string;
}

/**
 * Validates a response against a schema.
 */
export function validateResponse(
  endpoint: string,
  response: unknown,
  schema: SchemaField,
  statusCode: number = 200,
): ContractTestResult {
  const errors: string[] = [];
  let fieldsValidated = 0;
  let fieldsMissing = 0;
  let fieldsTypeMismatch = 0;

  const validate = (value: unknown, field: SchemaField, path: string): void => {
    fieldsValidated++;

    // Check type
    if (field.type !== 'any' && field.type !== 'null') {
      const actualType = getType(value);
      if (actualType !== field.type) {
        errors.push(`${path}: expected ${field.type}, got ${actualType}`);
        fieldsTypeMismatch++;
        return;
      }
    }

    // Check enum
    if (field.enum && !field.enum.includes(value as string | number | boolean)) {
      errors.push(`${path}: value "${value}" not in enum [${field.enum.join(', ')}]`);
      fieldsTypeMismatch++;
    }

    // Recurse into objects
    if (field.type === 'object' && value && typeof value === 'object' && field.properties) {
      const record = value as Record<string, unknown>;
      for (const [key, childSchema] of Object.entries(field.properties)) {
        if (childSchema.required && !(key in record)) {
          errors.push(`${path}.${key}: required field missing`);
          fieldsMissing++;
        } else if (key in record) {
          validate(record[key], childSchema, `${path}.${key}`);
        }
      }
    }

    // Recurse into arrays
    if (field.type === 'array' && Array.isArray(value) && field.items) {
      for (let i = 0; i < value.length; i++) {
        validate(value[i], field.items!, `${path}[${i}]`);
      }
    }
  };

  try {
    validate(response, schema, endpoint);
  } catch (error) {
    errors.push(`Validation error: ${(error as Error).message}`);
  }

  return {
    endpoint,
    passed: errors.length === 0,
    errors,
    statusCode,
    summary: { fieldsValidated, fieldsMissing, fieldsTypeMismatch },
  };
}

/**
 * Compares two schema versions and reports breaking changes.
 */
export function compareSchemas(
  endpoint: string,
  oldSchema: SchemaField,
  newSchema: SchemaField,
): BreakingChange[] {
  const changes: BreakingChange[] = [];

  const compare = (oldField: SchemaField, newField: SchemaField, path: string): void => {
    // Type change
    if (oldField.type !== newField.type) {
      changes.push({
        endpoint,
        changeType: 'type-changed',
        field: path,
        oldValue: oldField.type,
        newValue: newField.type,
        description: `Type changed at ${path}: ${oldField.type} → ${newField.type}`,
      });
    }

    // Enum changes
    if (oldField.enum && newField.enum) {
      const removed = oldField.enum.filter((v) => !newField.enum!.includes(v));
      if (removed.length > 0) {
        changes.push({
          endpoint,
          changeType: 'enum-changed',
          field: path,
          oldValue: `[${oldField.enum.join(', ')}]`,
          newValue: `[${newField.enum.join(', ')}]`,
          description: `Enum values removed at ${path}: ${removed.join(', ')}`,
        });
      }
    }

    // Required field added
    if (!oldField.required && newField.required) {
      changes.push({
        endpoint,
        changeType: 'required-added',
        field: path,
        oldValue: 'optional',
        newValue: 'required',
        description: `Field ${path} is now required (was optional)`,
      });
    }

    // Recurse into objects
    if (oldField.properties && newField.properties) {
      for (const [key, oldChild] of Object.entries(oldField.properties)) {
        if (!(key in newField.properties!)) {
          changes.push({
            endpoint,
            changeType: 'removed',
            field: `${path}.${key}`,
            oldValue: 'present',
            newValue: 'removed',
            description: `Field ${path}.${key} was removed from the schema`,
          });
        } else {
          compare(oldChild, newField.properties![key]!, `${path}.${key}`);
        }
      }
    }

    // Recurse into arrays
    if (oldField.items && newField.items) {
      compare(oldField.items, newField.items, `${path}[]`);
    }
  };

  compare(oldSchema, newSchema, endpoint);
  return changes;
}

function getType(value: unknown): SchemaType {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'string') return 'string';
  if (typeof value === 'number') return 'number';
  if (typeof value === 'boolean') return 'boolean';
  if (typeof value === 'object') return 'object';
  return 'any';
}

export { ValidationError };
