cmake_minimum_required(VERSION 3.20)
project(dem_cpp VERSION 0.1.0 LANGUAGES CXX)

if(NOT CMAKE_BUILD_TYPE AND NOT CMAKE_CONFIGURATION_TYPES)
  set(CMAKE_BUILD_TYPE Release CACHE STRING "Build type" FORCE)
endif()

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)
set(CMAKE_POSITION_INDEPENDENT_CODE ON)

# Include Homebrew prefixes automatically on Apple Silicon / Intel Macs
if(APPLE)
  if(EXISTS "/opt/homebrew")
    list(APPEND CMAKE_PREFIX_PATH "/opt/homebrew")
  endif()
  if(EXISTS "/usr/local")
    list(APPEND CMAKE_PREFIX_PATH "/usr/local")
  endif()

  # Help FindOpenMP locate Homebrew libomp under AppleClang
  if(CMAKE_CXX_COMPILER_ID MATCHES "Clang")
    foreach(_omp_prefix "/opt/homebrew/opt/libomp" "/usr/local/opt/libomp")
      if(EXISTS "${_omp_prefix}/include/omp.h" AND EXISTS "${_omp_prefix}/lib/libomp.dylib")
        set(OpenMP_C_FLAGS "-Xpreprocessor -fopenmp -I${_omp_prefix}/include" CACHE STRING "" FORCE)
        set(OpenMP_CXX_FLAGS "-Xpreprocessor -fopenmp -I${_omp_prefix}/include" CACHE STRING "" FORCE)
        set(OpenMP_C_LIB_NAMES "omp" CACHE STRING "" FORCE)
        set(OpenMP_CXX_LIB_NAMES "omp" CACHE STRING "" FORCE)
        set(OpenMP_omp_LIBRARY "${_omp_prefix}/lib/libomp.dylib" CACHE FILEPATH "" FORCE)
        break()
      endif()
    endforeach()
  endif()
endif()

option(DEM_ENABLE_OPENMP "Enable OpenMP parallelization" ON)

find_package(Eigen3 REQUIRED NO_MODULE)
find_package(Python3 COMPONENTS Interpreter Development.Module REQUIRED)
find_package(pybind11 CONFIG REQUIRED)
find_package(GTest REQUIRED)

if(DEM_ENABLE_OPENMP)
  find_package(OpenMP)
endif()

set(DEM_CORE_SOURCES
  src/spatial_hash.cpp
  src/mesh_bvh.cpp
  src/tracker.cpp
  src/presets.cpp
  src/solver.cpp
  src/vtk_writer.cpp
)

add_library(dem_core STATIC ${DEM_CORE_SOURCES})
target_include_directories(dem_core PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/include)
target_link_libraries(dem_core PUBLIC Eigen3::Eigen)

if(MSVC)
  target_compile_options(dem_core PRIVATE /W4)
else()
  target_compile_options(dem_core PRIVATE -Wall -Wextra -Wpedantic)
endif()

if(OpenMP_CXX_FOUND)
  target_link_libraries(dem_core PUBLIC OpenMP::OpenMP_CXX)
  target_compile_definitions(dem_core PUBLIC DEM_HAS_OPENMP=1)
else()
  target_compile_definitions(dem_core PUBLIC DEM_HAS_OPENMP=0)
endif()

# Python extension module
pybind11_add_module(dem_sim src/bindings.cpp)
target_link_libraries(dem_sim PRIVATE dem_core)
if(OpenMP_CXX_FOUND)
  target_link_libraries(dem_sim PRIVATE OpenMP::OpenMP_CXX)
endif()

# GoogleTest verification suite
enable_testing()
add_executable(dem_tests
  tests/test_spatial_hash.cpp
  tests/test_contact_physics.cpp
  tests/test_mesh_bvh.cpp
  tests/test_tracker_and_sealing.cpp
  tests/test_solver_accuracy.cpp
  tests/test_scale_fixes.cpp
)
target_link_libraries(dem_tests PRIVATE dem_core GTest::gtest_main)
if(OpenMP_CXX_FOUND)
  target_link_libraries(dem_tests PRIVATE OpenMP::OpenMP_CXX)
endif()

include(GoogleTest)
gtest_discover_tests(dem_tests)
