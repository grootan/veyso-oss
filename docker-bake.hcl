// Shared build definition for CI and for publishing. Keeping the target list
// here means the CI build and the release build cannot drift apart.

variable "REGISTRY" { default = "ghcr.io" }
variable "IMAGE_PREFIX" { default = "veyso/veyso" }
variable "TAGS" { default = "latest" }

group "default" {
  targets = ["api", "worker", "web", "site"]
}

target "_common" {
  context    = "."
  dockerfile = "Dockerfile"
  platforms  = ["linux/amd64"]
}

target "api" {
  inherits = ["_common"]
  target   = "api"
  tags     = [for tag in split(",", TAGS) : "${REGISTRY}/${IMAGE_PREFIX}/api:${tag}"]
}

target "worker" {
  inherits = ["_common"]
  target   = "worker"
  tags     = [for tag in split(",", TAGS) : "${REGISTRY}/${IMAGE_PREFIX}/worker:${tag}"]
}

target "web" {
  inherits = ["_common"]
  target   = "web"
  tags     = [for tag in split(",", TAGS) : "${REGISTRY}/${IMAGE_PREFIX}/web:${tag}"]
}

target "site" {
  inherits = ["_common"]
  target   = "site"
  tags     = [for tag in split(",", TAGS) : "${REGISTRY}/${IMAGE_PREFIX}/site:${tag}"]
}

