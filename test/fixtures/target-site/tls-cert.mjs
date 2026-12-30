/*
 * The fixture's TLS identity: a self-signed certificate for
 * 127.0.0.1 / localhost and its private key, as strings so no
 * .pem/.key file stands in the tree (.gitignore refuses those
 * names, for real secrets). This key is test-only and worthless
 * outside the fixture: the certificate is self-signed, names
 * only loopback, and the fixture binds loopback only, so the
 * pair can authenticate nothing to anyone. It is committed on
 * purpose - the fixture must serve the same identity on every
 * machine without an openssl at startup - and its validity runs
 * to 2126, so no expiry turns the suite red on a date; a
 * shorter-lived certificate would add a calendar failure that
 * says nothing about the code. Regenerate with:
 *   openssl req -x509 -newkey rsa:2048 -nodes -days 36500 \
 *     -subj "/CN=127.0.0.1" \
 *     -addext "subjectAltName=IP:127.0.0.1,DNS:localhost" \
 *     -addext "basicConstraints=critical,CA:FALSE" \
 *     -addext "keyUsage=critical,digitalSignature,keyEncipherment" \
 *     -addext "extendedKeyUsage=serverAuth"
 * No client trusts this certificate, by design: the libcurl
 * transport verifies against its bundled CA bundle and has no
 * route for a test CA to be handed to it, so a proxied https
 * navigation to the fixture fails verification - which is the
 * behaviour NEW-T117 pins. The https success path therefore
 * has no local fixture coverage; README.md's testing section
 * states that limit where the suite's coverage is claimed.
 */
export const FIXTURE_TLS_CERT = `-----BEGIN CERTIFICATE-----
MIIDSzCCAjOgAwIBAgIUMIUQ4awo+B+SibK0EQTlB+AgdZQwDQYJKoZIhvcNAQEL
BQAwFDESMBAGA1UEAwwJMTI3LjAuMC4xMCAXDTI2MTIzMDE5NDIzMFoYDzIxMjYx
MjA2MTk0MjMwWjAUMRIwEAYDVQQDDAkxMjcuMC4wLjEwggEiMA0GCSqGSIb3DQEB
AQUAA4IBDwAwggEKAoIBAQCpUZaeAjeGLYhvMnQUg22bgfvxoq6m98XOEWpt3oP8
KiNsVcfToUUd4du2Qzh+uhExb/lfKNidDAaGM8zU3T3cdjIibBhF5EFUg6p3QxKE
2rXruJ9e7OniINWlMx68XjpMc1hK97HB4Cguj9TLVEkJl7Yk0t6TET5QUYLIzbWy
OrrhToGuDvWbsnbSHD51X+JY06nkT0DA/+Ey4dIraNOc8hOvRHlYJW8O/zsXpq6N
2a5Eg9Ie5eHqeLcYU7MEBeCfR1fyh5lMenEzglMp3N4RJE62Klq6e+x2TA2IshMX
/VdzHLjp+D3qiBQQDDdMVNHka9MRvVj/+mMA1wnlc3sfAgMBAAGjgZIwgY8wHQYD
VR0OBBYEFPb/+/MGykD/3HRXunDlCWvThVzMMB8GA1UdIwQYMBaAFPb/+/MGykD/
3HRXunDlCWvThVzMMBoGA1UdEQQTMBGHBH8AAAGCCWxvY2FsaG9zdDAMBgNVHRMB
Af8EAjAAMA4GA1UdDwEB/wQEAwIFoDATBgNVHSUEDDAKBggrBgEFBQcDATANBgkq
hkiG9w0BAQsFAAOCAQEAJsAS2POYJyRGEgjNRnABcNtvDzUBu8XG5jotISKc/gFL
J1BAUKpZSjQjHIc51QCdSZ8wCDs89aRmKZIYsXUGuYLYZNMrzRE9NqeDPeciuYTJ
AEbGyjS03BapBdNo7rkD7vGhX1HS09AmQcefp80Wz/sIy0xMRFQwYpgDmrs6n5GA
8qoCBGyBnL5GEyVYP2C4ndF3hiX0b7oKlaFXWoKJEGkPJvyZvxePfJI40U8SODtC
etqKyp4h22XBqjTucwRyV2/MnoZHkl3lvLX+QNSFdSEF3VKyQsKJt3OP+KcEkPzc
0Rxd1FPHEvf4gumuWazBp99wxwsWyP+QwwMl+EgSPA==
-----END CERTIFICATE-----
`;

export const FIXTURE_TLS_KEY = `-----BEGIN PRIVATE KEY-----
MIIEvAIBADANBgkqhkiG9w0BAQEFAASCBKYwggSiAgEAAoIBAQCpUZaeAjeGLYhv
MnQUg22bgfvxoq6m98XOEWpt3oP8KiNsVcfToUUd4du2Qzh+uhExb/lfKNidDAaG
M8zU3T3cdjIibBhF5EFUg6p3QxKE2rXruJ9e7OniINWlMx68XjpMc1hK97HB4Cgu
j9TLVEkJl7Yk0t6TET5QUYLIzbWyOrrhToGuDvWbsnbSHD51X+JY06nkT0DA/+Ey
4dIraNOc8hOvRHlYJW8O/zsXpq6N2a5Eg9Ie5eHqeLcYU7MEBeCfR1fyh5lMenEz
glMp3N4RJE62Klq6e+x2TA2IshMX/VdzHLjp+D3qiBQQDDdMVNHka9MRvVj/+mMA
1wnlc3sfAgMBAAECgf8OqmakJ6NDYCiz6EarPWkfn8mW9+SB37yQSUruqJoqMi5D
drtSpHjSjRanTqWsVFs/JKBIZh/tvTMsguDLu8I7xZHJwof+pyrU74d7Upa3Wn0Z
fnUBgRR+Pt9j3wmpGqzQpHrrDolL6KQX6e4VPzewIpVLNw7YoxUFcKXNF9fGdrwh
amC6apuW2OkiZYFc7H8yYh2LSC9ScDXyQLd7ja3HCFGo2SC4wr84zgTHq/Tpk5oi
4/J169itXzgqFSBamwkoPvpGEy3gOf7E3T3MVG8ZqbJzXCgp+kMvZfjiun2ibTSc
waJRQ86NgGvwkXzKnxzcXroWcKOLFRAAykonYrECgYEA7UZAeriKwvsP11dLwUfQ
rl/9EOLDq2NAV4SYTwPxlwV23nahmkhgMR3qyH1EAlhX6sGGoEOkQDWK9HktLbPT
TKIVuYi+fbK3iWJLbOWgEQU5IcGVLEN0o1Q7v2wOXFV/E16fzjXHmUTGwltX5JZV
4G3ED+Jx3PVhFe0G9M8huasCgYEAtq5mhs46i+kvbH3LHJEDRKZlEE7G7sT8Jd4k
vm2iDBjObHp4psnHXEKNp5XtvpA6kZ5urc23j8D2/C28QwkAZooA4LH2k6KhQbg7
zIxzWCTm/XbvjE5SrSb76nTtLAs6VzUNphY8Qlxrx5c0aSkxPbbas9yNYyLmou5c
Q2lhGF0CgYADB8OpDZRQGy6/nFDOXiFvKLCtt4eyN6lJtNrRH4bFW/+Bpdg4hTYd
SnmGJ/tnYEN3LxOOFm8Rlt14c9e83rATKXrHjNSJ/G9VpNi7wk8CCKQLJ1LFZvMl
Zt0Ae9vPGBRwZeP6mTs8XOGA9/OuarEcFarMXSMBJG0h/434MHEI0wKBgQCt/5Mc
F1XgaWyIM5DAVsb8HljonYARcIKSNvJchuPwDbifzk8Y3dwLXkC6PK3D8nA2vubA
mM6cF7moHI/SccJ16EBJxHgNyrs5c5dRjv1WGWACT8R+qSNKVXVgrZoxd0hMQ/YK
GeevdYQbCUQcXeXO2FmbMxlgMZ/n1I0AkGCw6QKBgQC5f3sxa4EY1fNMKCPVIztr
eadvrs4Yp4DIOIzf3oKCeE3bGMU1UljA+4WfI1ZFfGjGLE8H0iBKARlgUSRAgQTb
/YSrpQKrDXX2CeoXn9MHaDz1PA+IwANwr/GAbM1fU2DP42C2KT06OIMSeDg5JpDv
+97r8V0SuByUsx/PeyDAGQ==
-----END PRIVATE KEY-----
`;
