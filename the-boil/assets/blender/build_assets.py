"""
Blender 5.3 headless sculpted PBR .glb asset builder for THE BOIL.
Run with:
  blender --background --factory-startup --python assets/blender/build_assets.py
"""

import os
import sys

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)

from mesh_utils import OUT_DIR
from turtle_meshes import build_hatchlings
from predator_meshes import build_gull, build_crab, build_raccoon, build_shark, build_sealion
from prop_meshes import (
    build_driftwood,
    build_rock,
    build_eggshell_half,
    build_lantern_post,
    build_seaweed_clump,
    build_beach_mine,
)


def main():
    print(f"Exporting Blender 5.3 sculpted PBR .glb assets to {OUT_DIR}")
    build_hatchlings()
    build_gull()
    build_crab(soft_mode=False)
    build_crab(soft_mode=True)
    build_raccoon()
    build_shark()
    build_sealion()
    build_driftwood()
    build_rock()
    build_eggshell_half()
    build_lantern_post()
    build_seaweed_clump()
    build_beach_mine()
    print("All sculpted .glb models exported successfully.")


if __name__ == "__main__":
    main()
