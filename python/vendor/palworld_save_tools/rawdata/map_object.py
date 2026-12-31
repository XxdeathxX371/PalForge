from typing import Any, Sequence

from palworld_save_tools.archive import *
from palworld_save_tools.rawdata import (
    build_process,
    connector,
    map_concrete_model,
    map_concrete_model_module,
    map_model,
)


def decode(
    reader: FArchiveReader, type_name: str, size: int, path: str
) -> dict[str, Any]:
    if type_name != "ArrayProperty":
        raise Exception(f"Expected ArrayProperty, got {type_name}")
    value = reader.property(type_name, size, path, nested_caller_path=path)
    for map_object in value["value"]["values"]:
        # Decode Model
        map_object["Model"]["value"]["RawData"]["value"] = map_model.decode_bytes(
            reader, map_object["Model"]["value"]["RawData"]["value"]["values"]
        )
        # Decode Model.Connector
        map_object["Model"]["value"]["Connector"]["value"]["RawData"]["value"] = (
            connector.decode_bytes(
                reader,
                map_object["Model"]["value"]["Connector"]["value"]["RawData"]["value"][
                    "values"
                ],
            )
        )
        # Decode Model.BuildProcess
        map_object["Model"]["value"]["BuildProcess"]["value"]["RawData"]["value"] = (
            build_process.decode_bytes(
                reader,
                map_object["Model"]["value"]["BuildProcess"]["value"]["RawData"][
                    "value"
                ]["values"],
            )
        )
        # Decode ConcreteModel
        map_object_id = map_object["MapObjectId"]["value"]
        map_object["ConcreteModel"]["value"]["RawData"]["value"] = (
            map_concrete_model.decode_bytes(
                reader,
                map_object["ConcreteModel"]["value"]["RawData"]["value"]["values"],
                map_object_id,
            )
        )
        # Decode ConcreteModel.ModuleMap
        for module in map_object["ConcreteModel"]["value"]["ModuleMap"]["value"]:
            module_type = module["key"]
            module_bytes = module["value"]["RawData"]["value"]["values"]
            module["value"]["RawData"]["value"] = (
                map_concrete_model_module.decode_bytes(
                    reader,
                    module_bytes,
                    module_type,
                )
            )
    return value


def encode(
    writer: FArchiveWriter, property_type: str, properties: dict[str, Any]
) -> int:
    if property_type != "ArrayProperty":
        raise Exception(f"Expected ArrayProperty, got {property_type}")
    properties = {k: v for k, v in properties.items() if k != "custom_type"}

    encoded_objects = []
    for map_object in properties["value"]["values"]:
        mo_copy = dict(map_object)
        model_copy = dict(map_object["Model"])
        model_val_copy = dict(map_object["Model"]["value"])
        # Encode Model
        if "values" not in model_val_copy["RawData"]["value"]:
            rd_copy = dict(model_val_copy["RawData"])
            rd_copy["value"] = {"values": map_model.encode_bytes(rd_copy["value"])}
            model_val_copy["RawData"] = rd_copy
        # Encode Model.Connector
        conn_copy = dict(model_val_copy["Connector"])
        conn_val_copy = dict(conn_copy["value"])
        if "values" not in conn_val_copy["RawData"]["value"]:
            crd_copy = dict(conn_val_copy["RawData"])
            crd_copy["value"] = {"values": connector.encode_bytes(crd_copy["value"])}
            conn_val_copy["RawData"] = crd_copy
            conn_copy["value"] = conn_val_copy
            model_val_copy["Connector"] = conn_copy
        # Encode Model.BuildProcess
        bp_copy = dict(model_val_copy["BuildProcess"])
        bp_val_copy = dict(bp_copy["value"])
        if "values" not in bp_val_copy["RawData"]["value"]:
            bprd_copy = dict(bp_val_copy["RawData"])
            bprd_copy["value"] = {"values": build_process.encode_bytes(bprd_copy["value"])}
            bp_val_copy["RawData"] = bprd_copy
            bp_copy["value"] = bp_val_copy
            model_val_copy["BuildProcess"] = bp_copy
        model_copy["value"] = model_val_copy
        mo_copy["Model"] = model_copy

        # Encode ConcreteModel
        cm_copy = dict(map_object["ConcreteModel"])
        cm_val_copy = dict(cm_copy["value"])
        if "values" not in cm_val_copy["RawData"]["value"]:
            cmrd_copy = dict(cm_val_copy["RawData"])
            cmrd_copy["value"] = {"values": map_concrete_model.encode_bytes(cmrd_copy["value"])}
            cm_val_copy["RawData"] = cmrd_copy
        # Encode ConcreteModel.ModuleMap
        mod_list = []
        for module in cm_val_copy["ModuleMap"]["value"]:
            if "values" not in module["value"]["RawData"]["value"]:
                module_type = module["key"]
                m_copy = dict(module)
                mv_copy = dict(module["value"])
                mrd_copy = dict(mv_copy["RawData"])
                mrd_copy["value"] = {
                    "values": map_concrete_model_module.encode_bytes(
                        mrd_copy["value"],
                        module_type,
                    )
                }
                mv_copy["RawData"] = mrd_copy
                m_copy["value"] = mv_copy
                mod_list.append(m_copy)
            else:
                mod_list.append(module)
        mm_copy = dict(cm_val_copy["ModuleMap"])
        mm_copy["value"] = mod_list
        cm_val_copy["ModuleMap"] = mm_copy
        cm_copy["value"] = cm_val_copy
        mo_copy["ConcreteModel"] = cm_copy
        encoded_objects.append(mo_copy)

    val_copy = dict(properties["value"])
    val_copy["values"] = encoded_objects
    properties["value"] = val_copy
    return writer.property_inner(property_type, properties)
