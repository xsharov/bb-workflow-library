type Fields = Record<string, unknown>

export function isObject(value: unknown): value is Fields {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

const types = new Set(["object", "array", "string", "boolean", "integer", "number", "null"])

export function schema(value: unknown, path: string): Fields {
  if (value === undefined || typeof value === "boolean") return {}
  if (!isObject(value)) throw new Error(`${path} must be a schema object or boolean`)
  const { type, properties, items, additionalProperties, required } = value
  if (type !== undefined) {
    const names = Array.isArray(type) ? type : [type]
    if (!names.length || !names.every(name => typeof name === "string" && types.has(name))) {
      throw new Error(`Invalid ${path}.type`)
    }
  }
  if (required !== undefined && (!Array.isArray(required) || !required.every(key => typeof key === "string"))) {
    throw new Error(`${path}.required must be an array of strings`)
  }
  if (properties !== undefined) {
    if (!isObject(properties)) throw new Error(`${path}.properties must be an object`)
    for (const [key, child] of Object.entries(properties)) schema(child, `${path}.properties.${key}`)
  }
  if (items !== undefined) schema(items, `${path}.items`)
  if (additionalProperties !== undefined) schema(additionalProperties, `${path}.additionalProperties`)
  if (value.enum !== undefined && (!Array.isArray(value.enum) || !value.enum.length)) {
    throw new Error(`${path}.enum must be a non-empty array`)
  }
  return value
}

function example(value: unknown): unknown {
  if (!isObject(value)) return null
  if ("const" in value) return value.const
  if ("default" in value) return value.default
  if (Array.isArray(value.examples) && value.examples.length) return value.examples[0]
  if (Array.isArray(value.enum)) return value.enum[0]
  const type = Array.isArray(value.type) ? value.type.find(item => item !== "null") : value.type
  if (type === "object" || value.properties || value.required) {
    const fields = isObject(value.properties) ? value.properties : {}
    const required = Array.isArray(value.required) ? value.required : []
    const keys = new Set([...Object.keys(fields), ...required])
    return Object.fromEntries([...keys].map(key => [key, example(Object.hasOwn(fields, key) ? fields[key] : {})]))
  }
  if (type === "array" || value.items !== undefined) {
    return typeof value.minItems === "number" && value.minItems > 0 ? [example(value.items)] : []
  }
  if (type === "integer" || type === "number") {
    if (typeof value.minimum === "number") return value.minimum
    if (typeof value.exclusiveMinimum === "number") return Math.floor(value.exclusiveMinimum) + 1
    if (typeof value.maximum === "number") return Math.min(value.maximum, 0)
    if (typeof value.exclusiveMaximum === "number") return Math.min(Math.ceil(value.exclusiveMaximum) - 1, 0)
    return 0
  }
  if (type === "boolean") return false
  if (type === "null") return null
  return ""
}

export function sampleInput(input: Fields): Fields {
  const result = example(input)
  return isObject(result) ? result : {}
}
