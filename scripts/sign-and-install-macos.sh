#!/usr/bin/env bash
set -euo pipefail

# Idempotent macOS code-signing & installation script for Smart Screen Recorder.
# - Uses a dedicated dev keychain (~/Library/Keychains/enteesee-dev.keychain-db)
# - Never uses sudo and never modifies login.keychain-db
# - Generates a stable self-signed code-signing certificate once and reuses it across builds
#   so macOS TCC Screen Recording remembers permission via a stable Designated Requirement.

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "Lỗi: script này chỉ chạy trên macOS (Darwin)." >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

CERT_NAME="Enteesee Screen Recorder Dev"
BUNDLE_ID="com.enteesee.screenrecorder"
APP_NAME="Smart Screen Recorder.app"

APP_SRC="${REPO_ROOT}/src-tauri/target/release/bundle/macos/${APP_NAME}"
HELPER_SRC="${REPO_ROOT}/src-tauri/helper/sck-record"
HELPER_SWIFT="${REPO_ROOT}/src-tauri/helper/sck-record.swift"
FFMPEG_SRC="${REPO_ROOT}/src-tauri/resources/ffmpeg"
CURSOR_SRC="${REPO_ROOT}/src-tauri/helper/cursor.png"

INSTALL_DIR="/Applications"
APP_DST="${INSTALL_DIR}/${APP_NAME}"

KEYCHAIN_DIR="${HOME}/Library/Keychains"
KEYCHAIN_PATH="${KEYCHAIN_DIR}/enteesee-dev.keychain-db"
KEYCHAIN_PASS_FILE="${KEYCHAIN_DIR}/.enteesee-dev.pass"

# Prefer macOS built-in LibreSSL (/usr/bin/openssl) for maximum compatibility with `security import`.
if [[ -x "/usr/bin/openssl" ]]; then
  OPENSSL_BIN="/usr/bin/openssl"
else
  OPENSSL_BIN="$(command -v openssl)"
fi

TMP_DIR=""
cleanup() {
  if [[ -n "${TMP_DIR}" && -d "${TMP_DIR}" ]]; then
    rm -rf "${TMP_DIR}"
  fi
}
trap cleanup EXIT

find_identity_sha1() {
  # Note: omit `-v` intentionally because a self-signed dev cert is not in System Root Trust,
  # yet is valid for `codesign` and yields a stable `certificate leaf = H"..."` Designated Requirement.
  security find-identity -p codesigning "${KEYCHAIN_PATH}" 2>/dev/null \
    | awk -v target="\"${CERT_NAME}\"" 'index($0, target) > 0 && length($2) == 40 && $2 ~ /^[0-9A-Fa-f]+$/ { print $2; exit }'
}

ensure_keychain_and_password() {
  mkdir -p "${KEYCHAIN_DIR}"

  if [[ -n "${ENTEESEE_KEYCHAIN_PASS:-}" ]]; then
    KEYCHAIN_PASS="${ENTEESEE_KEYCHAIN_PASS}"
  elif [[ -f "${KEYCHAIN_PASS_FILE}" ]]; then
    KEYCHAIN_PASS="$(cat "${KEYCHAIN_PASS_FILE}")"
  elif [[ ! -f "${KEYCHAIN_PATH}" ]]; then
    KEYCHAIN_PASS="$("${OPENSSL_BIN}" rand -base64 24 | tr -d '\r\n')"
    (
      umask 077
      printf '%s\n' "${KEYCHAIN_PASS}" > "${KEYCHAIN_PASS_FILE}"
    )
  else
    echo "Lỗi: đã tồn tại ${KEYCHAIN_PATH} nhưng không thấy ${KEYCHAIN_PASS_FILE}." >&2
    echo "Hãy đặt biến môi trường ENTEESEE_KEYCHAIN_PASS hoặc xóa ${KEYCHAIN_PATH} để tạo lại." >&2
    exit 1
  fi

  if [[ ! -f "${KEYCHAIN_PATH}" ]]; then
    echo "==> Tạo keychain riêng: ${KEYCHAIN_PATH}"
    security create-keychain -p "${KEYCHAIN_PASS}" "${KEYCHAIN_PATH}"
  else
    echo "==> Dùng lại keychain riêng: ${KEYCHAIN_PATH}"
  fi

  # Disable auto-lock on this dedicated dev keychain and unlock it.
  security unlock-keychain -p "${KEYCHAIN_PASS}" "${KEYCHAIN_PATH}"

  # Append dedicated keychain to user search list if not already listed,
  # preserving all existing keychains without modifying login.keychain-db.
  local existing=()
  local line kc found=0
  while IFS= read -r line; do
    kc="$(printf '%s' "${line}" | sed -e 's/^[[:space:]]*"//' -e 's/"[[:space:]]*$//')"
    if [[ -n "${kc}" ]]; then
      existing+=("${kc}")
      if [[ "${kc}" == "${KEYCHAIN_PATH}" ]]; then
        found=1
      fi
    fi
  done < <(security list-keychains -d user)

  if [[ "${found}" -eq 0 ]]; then
    if [[ "${#existing[@]}" -gt 0 ]]; then
      security list-keychains -d user -s "${existing[@]}" "${KEYCHAIN_PATH}"
    else
      security list-keychains -d user -s "${KEYCHAIN_PATH}"
    fi
  fi
}

ensure_signing_identity() {
  IDENTITY_SHA1="$(find_identity_sha1 || true)"

  if [[ -n "${IDENTITY_SHA1}" ]]; then
    echo "==> Tái sử dụng chứng chỉ ký sẵn có: '${CERT_NAME}' (${IDENTITY_SHA1})"
  else
    echo "==> Tạo chứng chỉ self-signed codeSigning: '${CERT_NAME}'"
    TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/enteesee-codesign.XXXXXX")"
    chmod 700 "${TMP_DIR}"

    local cfg="${TMP_DIR}/codesign.cnf"
    local key="${TMP_DIR}/codesign.key"
    local crt="${TMP_DIR}/codesign.crt"
    local p12="${TMP_DIR}/codesign.p12"
    local p12_pass
    p12_pass="$("${OPENSSL_BIN}" rand -hex 16)"

    cat > "${cfg}" <<EOF
[req]
distinguished_name = dn
x509_extensions = v3_codesign
prompt = no

[dn]
CN = ${CERT_NAME}

[v3_codesign]
basicConstraints = critical,CA:FALSE
keyUsage = critical,digitalSignature
extendedKeyUsage = critical,codeSigning
subjectKeyIdentifier = hash
EOF

    if ! "${OPENSSL_BIN}" req -x509 -newkey rsa:2048 -nodes \
      -keyout "${key}" \
      -out "${crt}" \
      -days 3650 \
      -sha256 \
      -config "${cfg}" \
      2>"${TMP_DIR}/openssl.log"; then
      cat "${TMP_DIR}/openssl.log" >&2
      exit 1
    fi

    local pkcs12_args=(-export -inkey "${key}" -in "${crt}" -name "${CERT_NAME}" -out "${p12}" -passout "pass:${p12_pass}")
    if "${OPENSSL_BIN}" version 2>/dev/null | grep -q '^OpenSSL 3\.'; then
      pkcs12_args+=(-legacy)
    fi
    "${OPENSSL_BIN}" pkcs12 "${pkcs12_args[@]}"

    security import "${p12}" \
      -k "${KEYCHAIN_PATH}" \
      -P "${p12_pass}" \
      -f pkcs12 \
      -T /usr/bin/codesign \
      -T /usr/bin/security

    IDENTITY_SHA1="$(find_identity_sha1 || true)"
    if [[ -z "${IDENTITY_SHA1}" ]]; then
      echo "Lỗi: đã import chứng chỉ nhưng không tìm thấy identity '${CERT_NAME}' trong ${KEYCHAIN_PATH}." >&2
      exit 1
    fi
    echo "==> Đã tạo chứng chỉ ký: '${CERT_NAME}' (${IDENTITY_SHA1})"
  fi

  # Allow codesign to access the private key non-interactively (no password dialog).
  security set-key-partition-list \
    -S apple-tool:,apple:,codesign: \
    -s -k "${KEYCHAIN_PASS}" "${KEYCHAIN_PATH}" >/dev/null
}

prepare_bundle_resources() {
  if [[ ! -d "${APP_SRC}" ]]; then
    echo "Lỗi: không tìm thấy bundle app tại:" >&2
    echo "  ${APP_SRC}" >&2
    echo "Hãy chạy 'npm run tauri build' trước." >&2
    exit 1
  fi
  if [[ ! -f "${HELPER_SRC}" && -f "${HELPER_SWIFT}" ]]; then
    echo "==> Biên dịch helper sck-record từ sck-record.swift"
    swiftc -O "${HELPER_SWIFT}" -o "${HELPER_SRC}"
  fi
  if [[ ! -f "${HELPER_SRC}" ]]; then
    echo "Lỗi: không tìm thấy helper tại ${HELPER_SRC}" >&2
    exit 1
  fi
  if [[ ! -f "${CURSOR_SRC}" ]]; then
    echo "Lỗi: không tìm thấy cursor.png tại ${CURSOR_SRC}" >&2
    exit 1
  fi

  local res_dir="${APP_SRC}/Contents/Resources"
  mkdir -p "${res_dir}"

  echo "==> Copy sck-record và cursor.png vào Contents/Resources"
  cp -f "${HELPER_SRC}" "${res_dir}/sck-record"
  chmod 755 "${res_dir}/sck-record"

  if [[ -f "${FFMPEG_SRC}" ]]; then
    echo "==> Copy bundled ffmpeg vào Contents/Resources"
    cp -f "${FFMPEG_SRC}" "${res_dir}/ffmpeg"
    chmod 755 "${res_dir}/ffmpeg"
  fi

  cp -f "${CURSOR_SRC}" "${res_dir}/cursor.png"
  chmod 644 "${res_dir}/cursor.png"

  # Remove FinderInfo/quarantine xattrs that can cause codesign failures.
  xattr -cr "${APP_SRC}"
}

sign_bundle() {
  local helper_in_bundle="${APP_SRC}/Contents/Resources/sck-record"
  local ffmpeg_in_bundle="${APP_SRC}/Contents/Resources/ffmpeg"

  if [[ -f "${ffmpeg_in_bundle}" ]]; then
    echo "==> Ký bundled ffmpeg (identity=${IDENTITY_SHA1})"
    codesign --force \
      --timestamp=none \
      --keychain "${KEYCHAIN_PATH}" \
      --sign "${IDENTITY_SHA1}" \
      "${ffmpeg_in_bundle}"
  fi

  echo "==> Ký helper sck-record (identity=${IDENTITY_SHA1}, id=${BUNDLE_ID})"
  codesign --force \
    --timestamp=none \
    --keychain "${KEYCHAIN_PATH}" \
    --sign "${IDENTITY_SHA1}" \
    --identifier "${BUNDLE_ID}" \
    "${helper_in_bundle}"

  echo "==> Ký app bundle (identity=${IDENTITY_SHA1}, id=${BUNDLE_ID})"
  codesign --force \
    --timestamp=none \
    --keychain "${KEYCHAIN_PATH}" \
    --sign "${IDENTITY_SHA1}" \
    --identifier "${BUNDLE_ID}" \
    "${APP_SRC}"
}

install_app() {
  if [[ ! -w "${INSTALL_DIR}" ]]; then
    echo "Lỗi: user hiện tại không có quyền ghi vào ${INSTALL_DIR} (script không dùng sudo)." >&2
    exit 1
  fi
  if [[ -e "${APP_DST}" && ! -w "${APP_DST}" ]]; then
    echo "Lỗi: không có quyền ghi đè ${APP_DST} (script không dùng sudo)." >&2
    exit 1
  fi

  echo "==> Cài đặt vào ${APP_DST}"
  rm -rf "${APP_DST}"
  ditto "${APP_SRC}" "${APP_DST}"
}

verify_and_print_requirements() {
  local installed_helper="${APP_DST}/Contents/Resources/sck-record"

  echo "==> Kiểm tra chữ ký số"
  codesign --verify --strict --verbose=2 "${installed_helper}"
  codesign --verify --deep --strict --verbose=2 "${APP_DST}"

  echo ""
  echo "==> Designated Requirement (App):"
  local app_req
  app_req="$(codesign -d -r- "${APP_DST}" 2>&1)"
  printf '%s\n' "${app_req}"

  echo ""
  echo "==> Designated Requirement (Helper sck-record):"
  local helper_req
  helper_req="$(codesign -d -r- "${installed_helper}" 2>&1)"
  printf '%s\n' "${helper_req}"

  if printf '%s\n' "${app_req}" | grep -q 'cdhash'; then
    echo "Cảnh báo: Designated Requirement vẫn chứa cdhash (ký chưa ổn định theo chứng chỉ)!" >&2
    exit 1
  fi

  echo ""
  echo "Hoàn tất! Đã ký ổn định và cài tại: ${APP_DST}"
  echo "Lưu ý: lần đầu chuyển từ bản ad-hoc sang chứng chỉ '${CERT_NAME}', nếu macOS vẫn giữ entry cũ,"
  echo "hãy gỡ/bật lại quyền Screen Recording (hoặc chạy: tccutil reset ScreenCapture ${BUNDLE_ID}) một lần duy nhất."
}

main() {
  ensure_keychain_and_password
  ensure_signing_identity
  prepare_bundle_resources
  sign_bundle
  install_app
  verify_and_print_requirements
}

main "$@"
