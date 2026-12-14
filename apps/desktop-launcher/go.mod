module pi/apps/desktop-launcher

go 1.24

require (
	pi/packages/protocol v0.0.0
	pi/packages/redaction v0.0.0
)

replace (
	pi/packages/protocol => ../../packages/protocol
	pi/packages/redaction => ../../packages/redaction
)
