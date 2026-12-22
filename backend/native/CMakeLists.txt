cmake_minimum_required(VERSION 3.18)
project(pockettts_native LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_POSITION_INDEPENDENT_CODE ON)
if(NOT CMAKE_BUILD_TYPE)
  set(CMAKE_BUILD_TYPE Release)
endif()

option(POCKETTTS_BUILD_TESTS "Build the small native smoke-test tool" OFF)

# ---------------------------------------------------------------------------
# SentencePiece (static, vendored source in third_party/sentencepiece)
# ---------------------------------------------------------------------------
set(SPM_ENABLE_SHARED OFF CACHE BOOL "" FORCE)
set(SPM_ENABLE_TCMALLOC OFF CACHE BOOL "" FORCE)
set(SPM_PROTOBUF_PROVIDER "internal" CACHE STRING "" FORCE)
set(SPM_ABSL_PROVIDER "internal" CACHE STRING "" FORCE)
set(SPM_ENABLE_NFKC_COMPILE OFF CACHE BOOL "" FORCE)
set(SPM_BUILD_TEST OFF CACHE BOOL "" FORCE)
add_subdirectory(third_party/sentencepiece EXCLUDE_FROM_ALL)
if(MSVC)
  target_compile_options(sentencepiece-static PRIVATE /w)
else()
  target_compile_options(sentencepiece-static PRIVATE -w)
endif()

# ---------------------------------------------------------------------------
# ONNX Runtime
#   Resolution order:
#     1. -DONNXRUNTIME_ROOT=<dir with include/ and lib/>
#     2. find_package(onnxruntime CONFIG)
#     3. system library (find_library + default include dirs)
# ---------------------------------------------------------------------------
if(ONNXRUNTIME_ROOT)
  find_path(ONNXRUNTIME_INCLUDE_DIR onnxruntime_cxx_api.h
    PATHS "${ONNXRUNTIME_ROOT}/include" "${ONNXRUNTIME_ROOT}/include/onnxruntime/core/session"
    NO_DEFAULT_PATH)
  find_library(ONNXRUNTIME_LIBRARY
    NAMES onnxruntime
    PATHS "${ONNXRUNTIME_ROOT}/lib" "${ONNXRUNTIME_ROOT}/lib64"
    NO_DEFAULT_PATH)
else()
  find_package(onnxruntime CONFIG QUIET)
  find_path(ONNXRUNTIME_INCLUDE_DIR onnxruntime_cxx_api.h
    PATHS /usr/include/onnxruntime /usr/local/include/onnxruntime
          /usr/include /usr/local/include
          /usr/include/onnxruntime/core/session
          /opt/homebrew/include/onnxruntime ENV PREFIX/include/onnxruntime)
  find_library(ONNXRUNTIME_LIBRARY NAMES onnxruntime)
endif()

if(NOT ONNXRUNTIME_LIBRARY)
  message(FATAL_ERROR "ONNX Runtime library not found. Pass -DONNXRUNTIME_ROOT=<dir>.")
endif()
if(NOT ONNXRUNTIME_INCLUDE_DIR)
  message(FATAL_ERROR "ONNX Runtime headers not found. Pass -DONNXRUNTIME_ROOT=<dir>.")
endif()
message(STATUS "ONNX Runtime library: ${ONNXRUNTIME_LIBRARY}")
message(STATUS "ONNX Runtime headers: ${ONNXRUNTIME_INCLUDE_DIR}")

# ---------------------------------------------------------------------------
# PocketTTS native library (inference runtime + streaming C API)
# ---------------------------------------------------------------------------
add_library(pockettts SHARED
  pocket_tts.cpp
  third_party/sonic/sonic.c
)
target_compile_definitions(pockettts PRIVATE PTT_SHARED_LIB)
target_include_directories(pockettts PRIVATE
  "${ONNXRUNTIME_INCLUDE_DIR}"
  "${ONNXRUNTIME_INCLUDE_DIR}/onnxruntime/core/session"
  "${CMAKE_CURRENT_LIST_DIR}/third_party/sentencepiece/src"
  "${CMAKE_CURRENT_LIST_DIR}/third_party/dr_libs"
  "${CMAKE_CURRENT_LIST_DIR}/third_party/sonic"
)
target_link_libraries(pockettts PRIVATE sentencepiece-static ${ONNXRUNTIME_LIBRARY})
if(UNIX AND NOT APPLE)
  target_link_libraries(pockettts PRIVATE pthread dl)
  # libonnxruntime.so uses the system libprotobuf-lite dynamically. Hide the
  # statically linked SentencePiece/protobuf symbols so they cannot interpose
  # on ONNX Runtime's own protobuf calls at load time.
  target_link_options(pockettts PRIVATE "LINKER:--exclude-libs,ALL")
endif()
if(WIN32)
  target_link_libraries(pockettts PRIVATE ws2_32)
endif()
if(MSVC)
  target_compile_options(pockettts PRIVATE /w)
else()
  target_compile_options(pockettts PRIVATE -w)
endif()
# Make the C API visible from ctypes on Windows as well.
set_target_properties(pockettts PROPERTIES WINDOWS_EXPORT_ALL_SYMBOLS ON)

# Copy next to the Python backend for easy loading
set_target_properties(pockettts PROPERTIES
  LIBRARY_OUTPUT_DIRECTORY "${CMAKE_CURRENT_LIST_DIR}/../app/native_lib"
  RUNTIME_OUTPUT_DIRECTORY "${CMAKE_CURRENT_LIST_DIR}/../app/native_lib"
)

if(POCKETTTS_BUILD_TESTS)
  add_executable(ptt_smoke ptt_smoke.cpp)
  target_include_directories(ptt_smoke PRIVATE "${CMAKE_CURRENT_LIST_DIR}")
  target_link_libraries(ptt_smoke PRIVATE pockettts)
endif()
